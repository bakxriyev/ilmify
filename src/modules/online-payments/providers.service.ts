import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { OnlinePaymentsService, ST, TxRow } from './online-payments.service';
import { basic, same } from './secrets';

/*
 * Server side of the four providers, each exactly as its merchant spec describes:
 *  - Payme Merchant API (JSON-RPC, HTTP 200 always, amounts in tiyin)       developer.help.paycom.uz
 *  - Click SHOP API (Prepare/Complete, form-urlencoded, md5 sign, so'm)     docs.click.uz/shop-api
 *  - Uzum Bank Merchant API (check/create/confirm/reverse/status, tiyin)    developer.uzumbank.uz/merchant
 *  - Paynet UWS (JSON-RPC 2.0, tiyin, HTTP 401 on bad credentials)          paynet.uz/developer-guide
 * Every center has its own merchant account; the URL's hook key says which.
 */

const PAYME_TIMEOUT = 43_200_000; // 12 hours
const UZUM_TIMEOUT = 30 * 60_000; // 30 minutes
const tiyin = (sum: number) => Math.round(Number(sum) * 100);

type Reply = { status: number; body: any };

@Injectable()
export class ProvidersService {
  private readonly log = new Logger('PaymentHooks');

  constructor(private readonly svc: OnlinePaymentsService) {}

  /* ================================================================ PAYME */
  async payme(hook: string, auth: string | undefined, body: any): Promise<any> {
    const id = body?.id ?? null;
    const err = (code: number, uz: string, ru: string, en: string, data?: string) => ({
      error: { code, message: { uz, ru, en }, ...(data ? { data } : {}) },
      id,
    });
    const ok = (result: any) => ({ result, id });
    const denied = () => err(-32504, 'Ruxsat yo‘q', 'Недостаточно привилегий', 'Insufficient privileges');

    const m = await this.svc.methodByHook(hook, 'payme');
    if (!m?.enabled) return denied();
    const s = this.svc.secretsOf(m);
    const cred = basic(auth);
    const pass = m.test_mode ? s.test_key : s.key;
    const login = m.config?.login || 'Paycom';
    if (!cred || !pass || !same(cred[0], login) || !same(cred[1], pass)) return denied();
    if (!body || typeof body !== 'object' || typeof body.method !== 'string' || typeof body.params !== 'object' || !body.params) {
      return err(-32600, 'So‘rov noto‘g‘ri', 'Неверный запрос', 'Invalid request');
    }
    const p = body.params;

    const notFound = () => err(-31050, 'Buyurtma topilmadi', 'Заказ не найден', 'Order not found', 'order_id');
    const closed = () => err(-31051, 'Buyurtma to‘langan yoki bekor qilingan', 'Заказ оплачен или отменён', 'Order already paid or cancelled', 'order_id');
    const badAmount = () => err(-31001, 'Summa noto‘g‘ri', 'Неверная сумма', 'Incorrect amount');
    const cant = () => err(-31008, 'Amalni bajarib bo‘lmaydi', 'Невозможно выполнить операцию', 'Unable to perform operation');
    const noTx = () => err(-31003, 'Tranzaksiya topilmadi', 'Транзакция не найдена', 'Transaction not found');

    const checkOrder = async () => {
      const order = await this.svc.orderFor(m, p.account?.order_id);
      if (!order) return { e: notFound() };
      if ((await this.svc.orderState(order)) !== 'ok') return { e: closed() };
      if (Number(p.amount) !== tiyin(order.amount)) return { e: badAmount() };
      return { order };
    };
    const expired = (tx: TxRow) => Date.now() - tx.create_time > PAYME_TIMEOUT;
    const view = (tx: TxRow) => ({ transaction: String(tx.id), state: tx.state });

    switch (body.method) {
      case 'CheckPerformTransaction': {
        const r = await checkOrder();
        if (r.e) return r.e;
        const detail = m.config?.ikpu
          ? {
              detail: {
                receipt_type: 0,
                items: [
                  {
                    title: 'O‘qish uchun to‘lov',
                    price: tiyin(r.order!.amount),
                    count: 1,
                    code: m.config.ikpu,
                    ...(m.config.package_code ? { package_code: m.config.package_code } : {}),
                    vat_percent: 0,
                  },
                ],
              },
            }
          : {};
        return ok({ allow: true, ...detail });
      }

      case 'CreateTransaction': {
        const existing = await this.svc.txByExt(m.id, p.id);
        if (existing) {
          if (existing.state !== ST.CREATED) return cant();
          if (expired(existing)) {
            await this.svc.cancel(existing.id, 4);
            return cant();
          }
          return ok({ create_time: existing.create_time, ...view(existing) });
        }
        if (typeof p.id !== 'string' || !p.id) return err(-32600, 'So‘rov noto‘g‘ri', 'Неверный запрос', 'Invalid request');
        const r = await checkOrder();
        if (r.e) return r.e;
        // A one-time invoice: while one transaction waits for the card, no second one.
        if (await this.svc.hasActiveTx(r.order!.id, p.id)) return cant();
        const { tx } = await this.svc.createTx(m, {
          ext_id: p.id,
          order_id: r.order!.id,
          student_id: r.order!.student_id,
          amount: r.order!.amount,
          ext_time: Number(p.time) || Date.now(),
        });
        if (tx.state !== ST.CREATED) return cant();
        return ok({ create_time: tx.create_time, ...view(tx) });
      }

      case 'PerformTransaction': {
        const tx = await this.svc.txByExt(m.id, p.id);
        if (!tx) return noTx();
        if (tx.state === ST.PERFORMED) return ok({ perform_time: tx.perform_time, ...view(tx) });
        if (tx.state !== ST.CREATED) return cant();
        if (expired(tx)) {
          await this.svc.cancel(tx.id, 4);
          return cant();
        }
        const done = await this.svc.perform(tx.id, `Payme #${tx.ext_id}`);
        return ok({ perform_time: done.perform_time, ...view(done) });
      }

      case 'CancelTransaction': {
        const tx = await this.svc.txByExt(m.id, p.id);
        if (!tx) return noTx();
        const done = tx.state < 0 ? tx : await this.svc.cancel(tx.id, Number.isInteger(p.reason) ? p.reason : null);
        return ok({ cancel_time: done.cancel_time, ...view(done) });
      }

      case 'CheckTransaction': {
        const tx = await this.svc.txByExt(m.id, p.id);
        if (!tx) return noTx();
        return ok({
          create_time: tx.create_time,
          perform_time: tx.perform_time || 0,
          cancel_time: tx.cancel_time || 0,
          transaction: String(tx.id),
          state: tx.state,
          reason: tx.reason ?? null,
        });
      }

      case 'GetStatement': {
        const rows = await this.svc.txList(m.id, Number(p.from) || 0, Number(p.to) || 0);
        return ok({
          transactions: rows.map((tx) => ({
            id: tx.ext_id,
            time: tx.ext_time ?? tx.create_time,
            amount: tiyin(tx.amount),
            account: { order_id: String(tx.order_id ?? '') },
            create_time: tx.create_time,
            perform_time: tx.perform_time || 0,
            cancel_time: tx.cancel_time || 0,
            transaction: String(tx.id),
            state: tx.state,
            reason: tx.reason ?? null,
          })),
        });
      }

      default:
        return err(-32601, 'Metod topilmadi', 'Метод не найден', 'Method not found', String(body.method));
    }
  }

  /* ================================================================ CLICK */
  async click(hook: string, stage: string, b: any): Promise<any> {
    const fail = (error: number, error_note: string) => ({
      click_trans_id: b?.click_trans_id ?? null,
      merchant_trans_id: b?.merchant_trans_id ?? null,
      error,
      error_note,
    });
    const m = await this.svc.methodByHook(hook, 'click');
    if (!m?.enabled) return fail(-8, 'Error in request from click');
    const action = Number(b?.action);
    if (!b || !b.click_trans_id || !b.sign_string || !['prepare', 'complete'].includes(stage)) return fail(-8, 'Error in request from click');
    if ((stage === 'prepare' && action !== 0) || (stage === 'complete' && action !== 1)) return fail(-3, 'Action not found');

    const secret = this.svc.secretsOf(m).secret_key || '';
    const sign = createHash('md5')
      .update(
        `${b.click_trans_id}${b.service_id}${secret}${b.merchant_trans_id}${action === 1 ? b.merchant_prepare_id ?? '' : ''}${b.amount}${b.action}${b.sign_time}`,
      )
      .digest('hex');
    if (!secret || !same(sign, String(b.sign_string).toLowerCase())) return fail(-1, 'SIGN CHECK FAILED!');
    if (String(b.service_id) !== String(m.config?.service_id)) return fail(-8, 'Error in request from click');
    const amount = Number(b.amount);

    if (action === 0) {
      const order = await this.svc.orderFor(m, b.merchant_trans_id);
      if (!order) return fail(-5, 'User does not exist');
      const existing = await this.svc.txByExt(m.id, String(b.click_trans_id));
      if (existing?.state === ST.PERFORMED) return fail(-4, 'Already paid');
      if (existing && existing.state < 0) return fail(-9, 'Transaction cancelled');
      if (!existing) {
        const st = await this.svc.orderState(order);
        if (st === 'paid') return fail(-4, 'Already paid');
        if (st !== 'ok') return fail(-9, 'Transaction cancelled');
      }
      if (!Number.isFinite(amount) || Math.abs(amount - order.amount) > 0.009) return fail(-2, 'Incorrect parameter amount');
      const { tx } = existing
        ? { tx: existing }
        : await this.svc.createTx(m, {
            ext_id: String(b.click_trans_id),
            order_id: order.id,
            student_id: order.student_id,
            amount: order.amount,
            ext_time: Date.now(),
            meta: { click_paydoc_id: b.click_paydoc_id ?? null },
          });
      return { click_trans_id: b.click_trans_id, merchant_trans_id: b.merchant_trans_id, merchant_prepare_id: tx.id, error: 0, error_note: 'Success' };
    }

    // Complete
    const tx = await this.svc.txById(m.id, Number(b.merchant_prepare_id));
    if (!tx || tx.ext_id !== String(b.click_trans_id)) return fail(-6, 'Transaction does not exist');
    if (tx.state === ST.PERFORMED) return fail(-4, 'Already paid');
    if (tx.state < 0) return fail(-9, 'Transaction cancelled');
    if (Number(b.error) < 0) {
      // Click could not take the money: the payment is cancelled on our side too.
      await this.svc.cancel(tx.id, null);
      return fail(-9, 'Transaction cancelled');
    }
    if (!Number.isFinite(amount) || Math.abs(amount - tx.amount) > 0.009) return fail(-2, 'Incorrect parameter amount');
    const done = await this.svc.perform(tx.id, `Click #${tx.ext_id}`);
    return { click_trans_id: b.click_trans_id, merchant_trans_id: b.merchant_trans_id, merchant_confirm_id: done.id, error: 0, error_note: 'Success' };
  }

  /* ================================================================= UZUM */
  async uzum(hook: string, op: string, auth: string | undefined, b: any): Promise<Reply> {
    const fail = (code: number): Reply => ({
      status: 400,
      body: { serviceId: b?.serviceId ?? null, timestamp: Date.now(), status: 'FAILED', errorCode: String(code) },
    });
    const m = await this.svc.methodByHook(hook, 'uzum');
    if (!m?.enabled) return fail(10001);
    const s = this.svc.secretsOf(m);
    const cred = basic(auth);
    if (!cred || !s.login || !s.password || !same(cred[0], s.login) || !same(cred[1], s.password)) return fail(10001);
    if (!b || typeof b !== 'object') return fail(10002);
    if (!b.serviceId) return fail(10005);
    if (String(b.serviceId) !== String(m.config?.service_id)) return fail(10006);
    const field = m.config?.field || 'account';
    const account = b.params?.[field] ?? b.params?.account;
    const base = { serviceId: b.serviceId };
    const statusName = (tx: TxRow) => (tx.state === ST.PERFORMED ? 'CONFIRMED' : tx.state === ST.CREATED ? 'CREATED' : tx.state === ST.REVERSED ? 'REVERSED' : 'FAILED');

    switch (op) {
      case 'check': {
        if (account === undefined || account === null || account === '') return fail(10005);
        const st = await this.svc.studentByAccount(m.center_id, account);
        if (!st) return fail(10007);
        const debt = await this.svc.debtOf(st.id);
        return {
          status: 200,
          body: {
            ...base,
            timestamp: Date.now(),
            status: 'OK',
            data: { account: { value: String(st.id) }, fio: { value: this.svc.maskedName(st) }, debt: { value: String(debt) } },
          },
        };
      }
      case 'create': {
        if (!b.transId || b.amount === undefined) return fail(10005);
        if (await this.svc.txByExt(m.id, String(b.transId))) return fail(10010);
        if (account === undefined || account === null || account === '') return fail(10005);
        const st = await this.svc.studentByAccount(m.center_id, account);
        if (!st) return fail(10007);
        const amount = Number(b.amount);
        if (!Number.isInteger(amount) || amount <= 0) return fail(10011);
        if (amount < 100_000) return fail(10012); // 1 000 so'm
        if (amount > 10_000_000_000) return fail(10013); // 100 000 000 so'm
        const { tx, created } = await this.svc.createTx(m, {
          ext_id: String(b.transId),
          student_id: st.id,
          amount: amount / 100,
          ext_time: Number(b.timestamp) || Date.now(),
          meta: { params: b.params ?? null },
        });
        if (!created) return fail(10010);
        return { status: 200, body: { ...base, transId: b.transId, status: 'CREATED', transTime: tx.create_time, data: {}, amount } };
      }
      case 'confirm': {
        if (!b.transId) return fail(10005);
        const tx = await this.svc.txByExt(m.id, String(b.transId));
        if (!tx) return fail(10014);
        if (tx.state === ST.PERFORMED) return fail(10016);
        if (tx.state < 0) return fail(10015);
        if (Date.now() - tx.create_time > UZUM_TIMEOUT) {
          await this.svc.cancel(tx.id, 4);
          return fail(10015);
        }
        const done = await this.svc.perform(tx.id, `Uzum ${tx.ext_id}`, { paymentSource: b.paymentSource ?? null, phone: b.phone ?? null });
        return { status: 200, body: { ...base, transId: b.transId, status: 'CONFIRMED', confirmTime: done.perform_time, data: {}, amount: tiyin(done.amount) } };
      }
      case 'reverse': {
        if (!b.transId) return fail(10005);
        const tx = await this.svc.txByExt(m.id, String(b.transId));
        if (!tx) return fail(10014);
        if (tx.state < 0) return fail(10018);
        const done = await this.svc.cancel(tx.id, 5);
        return { status: 200, body: { ...base, transId: b.transId, status: 'REVERSED', reverseTime: done.cancel_time, data: {}, amount: tiyin(done.amount) } };
      }
      case 'status': {
        if (!b.transId) return fail(10005);
        const tx = await this.svc.txByExt(m.id, String(b.transId));
        if (!tx) return fail(10014);
        return {
          status: 200,
          body: {
            ...base,
            transId: b.transId,
            status: statusName(tx),
            transTime: tx.create_time,
            confirmTime: tx.perform_time ?? null,
            reverseTime: tx.cancel_time ?? null,
            data: {},
            amount: tiyin(tx.amount),
          },
        };
      }
      default:
        return fail(10003);
    }
  }

  /* =============================================================== PAYNET */
  async paynet(hook: string, auth: string | undefined, b: any): Promise<Reply> {
    const m = await this.svc.methodByHook(hook, 'paynet');
    const s = m ? this.svc.secretsOf(m) : {};
    const cred = basic(auth);
    // Paynet: missing or wrong credentials are an HTTP 401, not a JSON-RPC error.
    if (!m?.enabled || !cred || !s.login || !s.password || !same(cred[0], s.login) || !same(cred[1], s.password)) {
      return { status: 401, body: {} };
    }
    const id = b?.id ?? null;
    const ok = (result: any): Reply => ({ status: 200, body: { jsonrpc: '2.0', id, result } });
    const bad = (code: number, message: string): Reply => ({ status: 200, body: { jsonrpc: '2.0', id, error: { code, message } } });
    if (!b || typeof b !== 'object' || b.jsonrpc !== '2.0' || typeof b.method !== 'string') return bad(-32600, 'Invalid Request');
    const p = b.params && typeof b.params === 'object' ? b.params : {};
    if (b.method !== 'ChangePassword') {
      if (p.serviceId === undefined) return bad(-32602, 'Required parameter missing: serviceId');
      if (String(p.serviceId) !== String(m.config?.service_id)) return bad(305, 'Service not found');
    }
    const field = m.config?.field || 'client_id';
    const accountOf = () => p.fields?.[field] ?? p.fields?.client_id;

    switch (b.method) {
      case 'GetInformation': {
        if (!p.fields || typeof p.fields !== 'object') return bad(-32602, 'Required parameter missing: fields');
        const st = await this.svc.studentByAccount(m.center_id, accountOf());
        if (!st) return bad(302, 'Client not found');
        const debt = await this.svc.debtOf(st.id);
        return ok({ status: 0, timestamp: paynetTime(), fields: { name: this.svc.maskedName(st), debt: String(debt) } });
      }
      case 'PerformTransaction': {
        if (p.amount === undefined || p.transactionId === undefined || !p.fields) return bad(-32602, 'Required parameter missing');
        if (await this.svc.txByExt(m.id, String(p.transactionId))) return bad(201, 'Transaction already exists');
        const st = await this.svc.studentByAccount(m.center_id, accountOf());
        if (!st) return bad(302, 'Client not found');
        const amount = Number(p.amount);
        if (!Number.isInteger(amount) || amount < 100_000) return bad(413, 'Invalid amount');
        if (amount > 10_000_000_000) return bad(415, 'Amount exceeds maximum limit');
        const { tx, created } = await this.svc.createAndPerform(
          m,
          {
            ext_id: String(p.transactionId),
            student_id: st.id,
            amount: amount / 100,
            ext_time: parsePaynet(p.transactionTime) ?? Date.now(),
            meta: { fields: p.fields },
          },
          `Paynet #${p.transactionId}`,
        );
        if (!created) return bad(201, 'Transaction already exists');
        return ok({ providerTrnId: tx.id, timestamp: paynetTime(tx.perform_time ?? Date.now()), fields: {} });
      }
      case 'CheckTransaction': {
        if (p.transactionId === undefined) return bad(-32602, 'Required parameter missing: transactionId');
        const tx = await this.svc.txByExt(m.id, String(p.transactionId));
        // An unknown transaction is a normal answer here (state 3), not an error.
        if (!tx || tx.state === ST.CREATED) return ok({ providerTrnId: tx?.id ?? 0, timestamp: paynetTime(), transactionState: 3 });
        return ok({
          providerTrnId: tx.id,
          timestamp: paynetTime(tx.state < 0 ? tx.cancel_time! : tx.perform_time!),
          transactionState: tx.state < 0 ? 2 : 1,
        });
      }
      case 'CancelTransaction': {
        if (p.transactionId === undefined) return bad(-32602, 'Required parameter missing: transactionId');
        const tx = await this.svc.txByExt(m.id, String(p.transactionId));
        if (!tx) return bad(203, 'Transaction not found');
        if (tx.state < 0) return bad(202, 'Transaction already cancelled');
        const done = await this.svc.cancel(tx.id, 5);
        return ok({ providerTrnId: done.id, timestamp: paynetTime(done.cancel_time!), transactionState: 2 });
      }
      case 'GetStatement': {
        const from = parsePaynet(p.dateFrom);
        const to = parsePaynet(p.dateTo);
        if (from === null || to === null) return bad(414, 'Invalid date format');
        const rows = await this.svc.txList(m.id, from, to, true);
        return ok({
          statements: rows.map((tx) => ({
            amount: tiyin(tx.amount),
            transactionId: Number(tx.ext_id),
            providerTrnId: tx.id,
            timestamp: paynetTime(tx.perform_time ?? tx.create_time),
          })),
        });
      }
      case 'ChangePassword': {
        const next = String(p.newPassword ?? '');
        if (next.length < 8) return bad(-32602, 'newPassword too short');
        await this.svc.setSecret(m, { password: next });
        this.log.log(`Paynet password changed for method ${m.id}`);
        return ok('success');
      }
      default:
        return bad(-32601, 'Method not found');
    }
  }
}

/** "YYYY-MM-DD HH:mm:ss" in Tashkent time (the process runs in Asia/Tashkent). */
function paynetTime(ms: number = Date.now()) {
  const d = new Date(ms);
  const z = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
}

function parsePaynet(v: any): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(v ?? ''));
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

