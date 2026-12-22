"""
The center's calling account. A small local service (127.0.0.1 only) the NestJS backend talks to:
signing a Telegram account in, and making one voice call that reads a text aloud.

It keeps no database: the backend stores the account's session (encrypted) and sends it with each
request. Needs CALLER_SECRET (and optionally CALLER_PORT) in the environment or in ../.env.
"""
import asyncio
import logging
import os
import tempfile
import time
from pathlib import Path

import edge_tts
from aiohttp import web
from pytgcalls import PyTgCalls
from pytgcalls.exceptions import CallBusy, CallDeclined, CallDiscarded, TimedOutAnswer
from pytgcalls.types import CallConfig, ChatUpdate, StreamEnded
from telethon import TelegramClient, errors
from telethon.sessions import StringSession
from telethon.tl.functions.contacts import ImportContactsRequest
from telethon.tl.types import InputPhoneContact

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("caller")

VOICES = {"female": "uz-UZ-MadinaNeural", "male": "uz-UZ-SardorNeural"}
RING_SECONDS = 35
MAX_TALK_SECONDS = 180


def env(name: str, default: str = "") -> str:
    if os.environ.get(name):
        return os.environ[name]
    dotenv = Path(__file__).resolve().parent.parent / ".env"
    if dotenv.exists():
        for line in dotenv.read_text(encoding="utf-8").splitlines():
            key, sep, value = line.partition("=")
            if sep and key.strip() == name:
                return value.strip().strip('"').strip("'")
    return default


SECRET = env("CALLER_SECRET")
pending: dict[int, dict] = {}
accounts: dict[int, "Account"] = {}


class Account:
    """One signed-in center account with its call engine."""

    def __init__(self, api_id: int, api_hash: str, session: str):
        self.session = session
        self.client = TelegramClient(StringSession(session), api_id, api_hash)
        self.calls = PyTgCalls(self.client)
        self.ended: dict[int, asyncio.Event] = {}
        self.lock = asyncio.Lock()
        self.started = False

    async def start(self):
        async with self.lock:
            if self.started:
                return
            await self.client.connect()
            if not await self.client.is_user_authorized():
                raise Problem("signed_out", "Akkauntdan chiqib ketilgan, qaytadan ulang")

            @self.calls.on_update()
            async def on_update(_, update):
                done = isinstance(update, StreamEnded) or (
                    isinstance(update, ChatUpdate) and update.status & ChatUpdate.Status.LEFT_CALL
                )
                if done and update.chat_id in self.ended:
                    self.ended[update.chat_id].set()

            await self.calls.start()
            self.started = True

    async def stop(self):
        try:
            await self.client.disconnect()
        except Exception:  # already gone
            pass

    async def find(self, person: dict):
        """Telegram lets an account reach a person only by username or phone number."""
        expected = int(person.get("chat_id") or 0)
        if person.get("username"):
            try:
                user = await self.client.get_entity(person["username"])
                if not expected or user.id == expected:
                    return user
            except (ValueError, errors.UsernameNotOccupiedError, errors.UsernameInvalidError):
                pass
        # A parent may have two numbers ("first,second"): the chat's owner is on one of them.
        for raw in str(person.get("phone") or "").split(","):
            phone = "".join(c for c in raw if c.isdigit())
            if len(phone) == 9:
                phone = "998" + phone
            if not phone:
                continue
            result = await self.client(
                ImportContactsRequest([InputPhoneContact(client_id=0, phone="+" + phone, first_name=person.get("name") or "Ilmify", last_name="")])
            )
            for user in result.users:
                if not expected or user.id == expected:
                    return user
        return None


class Problem(Exception):
    def __init__(self, status: str, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


async def account_of(body: dict) -> Account:
    center = int(body["center_id"])
    current = accounts.get(center)
    if current and current.session != body["session"]:
        await current.stop()
        current = None
    if not current:
        current = accounts[center] = Account(int(body["api_id"]), body["api_hash"], body["session"])
    try:
        await current.start()
    except Exception:
        accounts.pop(center, None)
        await current.stop()
        raise
    return current


async def speak(text: str, voice: str) -> str:
    handle, path = tempfile.mkstemp(suffix=".mp3", prefix="call_")
    os.close(handle)
    # Said twice: the first seconds are often lost while the person lifts the phone.
    spoken = f"Assalomu alaykum. {text} . . . Takrorlayman. {text} . . . Xayr, salomat bo'ling."
    await edge_tts.Communicate(spoken, VOICES.get(voice, VOICES["female"]), rate="-5%").save(path)
    return path


async def ring(account: Account, user_id: int, path: str) -> dict:
    account.ended[user_id] = asyncio.Event()
    try:
        for attempt in (1, 2):
            try:
                await account.calls.play(user_id, path, CallConfig(timeout=RING_SECONDS))
                break
            except (TimedOutAnswer, CallDeclined, CallBusy, CallDiscarded, errors.RPCError):
                raise
            except Exception as e:  # the media connection sometimes fails to set up: dial once more
                if attempt == 2:
                    raise
                log.warning("call %s failed to connect, dialling again: %s", user_id, e)
                await asyncio.sleep(3)
        started = time.monotonic()
        try:
            await asyncio.wait_for(account.ended[user_id].wait(), MAX_TALK_SECONDS)
        except asyncio.TimeoutError:
            pass
        return {"status": "answered", "seconds": int(time.monotonic() - started)}
    finally:
        account.ended.pop(user_id, None)
        try:
            await account.calls.leave_call(user_id)
        except Exception:  # the other side has hung up already
            pass


async def call(body: dict) -> dict:
    account = await account_of(body)
    user = await account.find(body["person"])
    if user is None:
        return {"status": "not_found", "detail": "Telegramda topilmadi (raqami yopiq yoki boshqa)"}
    path = await speak(body["text"], body.get("voice", "female"))
    try:
        return await ring(account, user.id, path)
    finally:
        Path(path).unlink(missing_ok=True)


def outcome(e: Exception) -> dict:
    if isinstance(e, Problem):
        return {"status": e.status, "detail": e.detail}
    if isinstance(e, TimedOutAnswer):
        return {"status": "no_answer", "detail": "Javob bermadi"}
    if isinstance(e, (CallDeclined, CallDiscarded)):
        return {"status": "declined", "detail": "Rad etdi"}
    if isinstance(e, CallBusy):
        return {"status": "busy", "detail": "Band"}
    if isinstance(e, errors.FloodWaitError):
        return {"status": "flood", "detail": f"Telegram cheklov qo'ydi: {e.seconds} soniya kutish kerak"}
    name = type(e).__name__
    message = str(e)
    if "PRIVACY" in message.upper() or "Privacy" in name:
        return {"status": "privacy", "detail": "Qo'ng'iroqlarni yopib qo'ygan"}
    if "PEER_FLOOD" in message.upper() or name == "PeerFloodError":
        return {"status": "flood", "detail": "Telegram akkauntni vaqtincha chekladi"}
    if isinstance(e, (errors.AuthKeyUnregisteredError, errors.SessionRevokedError, errors.UserDeactivatedBanError)):
        return {"status": "signed_out", "detail": "Akkaunt chiqib ketgan yoki bloklangan"}
    log.exception("call failed")
    return {"status": "failed", "detail": f"{name}: {message}"[:200]}


# ----------------------------------------------------------------- sign in


async def send_code(body: dict) -> dict:
    center = int(body["center_id"])
    old = pending.pop(center, None)
    if old:
        await old["client"].disconnect()
    client = TelegramClient(StringSession(), int(body["api_id"]), body["api_hash"])
    await client.connect()
    try:
        sent = await client.send_code_request(body["phone"])
    except Exception:
        await client.disconnect()
        raise
    pending[center] = {"client": client, "phone": body["phone"], "hash": sent.phone_code_hash, "at": time.monotonic()}
    return {"sent": True}


async def sign_in(body: dict) -> dict:
    center = int(body["center_id"])
    state = pending.get(center)
    if not state or time.monotonic() - state["at"] > 600:
        raise Problem("expired", "Kod muddati o'tdi, qaytadan so'rang")
    client = state["client"]
    try:
        if body.get("password"):
            await client.sign_in(password=body["password"])
        else:
            await client.sign_in(state["phone"], str(body.get("code", "")).strip(), phone_code_hash=state["hash"])
    except errors.SessionPasswordNeededError:
        return {"need_password": True}
    me = await client.get_me()
    session = client.session.save()
    pending.pop(center, None)
    await client.disconnect()
    return {"session": session, "name": " ".join(filter(None, [me.first_name, me.last_name])), "username": me.username or ""}


async def sign_out(body: dict) -> dict:
    current = accounts.pop(int(body["center_id"]), None)
    if current:
        await current.stop()
    client = TelegramClient(StringSession(body["session"]), int(body["api_id"]), body["api_hash"])
    await client.connect()
    try:
        await client.log_out()
    finally:
        await client.disconnect()
    return {"ok": True}


SIGN_IN_ERRORS = {
    "PhoneCodeInvalidError": "Kod noto'g'ri",
    "PhoneCodeExpiredError": "Kod muddati o'tdi, qaytadan so'rang",
    "PasswordHashInvalidError": "Ikki bosqichli parol noto'g'ri",
    "PhoneNumberInvalidError": "Telefon raqami noto'g'ri",
    "ApiIdInvalidError": "api_id yoki api_hash noto'g'ri",
    "PhoneNumberBannedError": "Bu raqam Telegramda bloklangan",
}


def route(handler, on_error):
    async def wrapped(request: web.Request):
        if not SECRET or request.headers.get("x-caller-secret") != SECRET:
            return web.json_response({"error": "forbidden"}, status=403)
        try:
            return web.json_response(await handler(await request.json()))
        except Exception as e:
            return on_error(e)

    return wrapped


def bad_request(e: Exception):
    if isinstance(e, Problem):
        message = e.detail
    elif isinstance(e, errors.FloodWaitError):
        message = f"Telegram {e.seconds} soniya kutishni so'rayapti"
    else:
        message = SIGN_IN_ERRORS.get(type(e).__name__) or f"{type(e).__name__}: {e}"[:200]
    return web.json_response({"error": message}, status=400)


app = web.Application()
app.add_routes(
    [
        web.post("/send-code", route(send_code, bad_request)),
        web.post("/sign-in", route(sign_in, bad_request)),
        web.post("/sign-out", route(sign_out, bad_request)),
        web.post("/call", route(call, lambda e: web.json_response(outcome(e)))),
    ]
)

if __name__ == "__main__":
    if not SECRET:
        raise SystemExit("CALLER_SECRET is not set")
    web.run_app(app, host="127.0.0.1", port=int(env("CALLER_PORT", "4071")))
