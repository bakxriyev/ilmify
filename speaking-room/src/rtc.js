/* Voice and video straight between the people of a room: one connection per partner. The person with
   the smaller number makes every offer, so two offers never cross. */
const VIDEO_KBPS = { 2: 700, 3: 380, 4: 260, 5: 190 };

export class Media {
  stream = new MediaStream();
  audio = null;
  video = null;
  facing = 'user';
  /** The microphone the student picked; empty: the system's own choice. */
  mic = '';

  async open(cam) {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'Unsupported' });
    if (this.audio?.readyState !== 'live') {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(this.mic && { deviceId: { ideal: this.mic } }) } });
      if (this.audio) this.stream.removeTrack(this.audio);
      this.audio = s.getAudioTracks()[0];
      this.stream.addTrack(this.audio);
    }
    if (cam) return this.camera(true);
    return true;
  }

  /** Another microphone, also in the middle of a talk. */
  async useMic(id) {
    this.mic = id;
    const old = this.audio;
    this.audio = null;
    old?.stop();
    if (old) this.stream.removeTrack(old);
    return this.open(false);
  }

  /** false: the camera did not open. */
  async camera(on) {
    if (!on) {
      if (this.video) {
        this.video.stop();
        this.stream.removeTrack(this.video);
        this.video = null;
      }
      return true;
    }
    if (this.video?.readyState === 'live') return true;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: this.facing, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } } });
      if (this.video) this.stream.removeTrack(this.video);
      this.video = s.getVideoTracks()[0];
      this.stream.addTrack(this.video);
      return true;
    } catch {
      return false;
    }
  }

  async flip() {
    this.facing = this.facing === 'user' ? 'environment' : 'user';
    await this.camera(false);
    return this.camera(true);
  }

  close() {
    for (const tr of this.stream.getTracks()) {
      tr.stop();
      this.stream.removeTrack(tr);
    }
    this.audio = this.video = null;
  }
}

class Peer {
  constructor(link, id, cid) {
    Object.assign(this, { link, id, cid, first: link.me < id, n: 0, seen: 0, ice: [], up: false, since: Date.now(), stream: new MediaStream(), voice: new MediaStream() });
    this.build();
  }

  build() {
    const pc = (this.pc = new RTCPeerConnection({ iceServers: this.link.ice, bundlePolicy: 'max-bundle' }));
    pc.onicecandidate = (e) => e.candidate && this.say({ ice: e.candidate.toJSON() });
    pc.ontrack = (e) => {
      const to = e.track.kind === 'audio' ? this.voice : this.stream;
      for (const old of to.getTracks()) to.removeTrack(old);
      to.addTrack(e.track);
      this.link.onStream(this, e.track.kind);
    };
    pc.onconnectionstatechange = () => {
      const up = pc.connectionState === 'connected';
      if (up !== this.up) {
        this.up = up;
        this.since = Date.now();
        this.link.onLink(this);
      }
      if (up) this.shape();
    };
    if (this.first) {
      this.a = pc.addTransceiver('audio', { direction: 'sendrecv', streams: [this.link.media.stream] });
      this.v = pc.addTransceiver('video', { direction: 'sendrecv', streams: [this.link.media.stream] });
      this.tracks();
      this.offer();
    }
  }

  say(data) {
    this.link.send(this.id, this.cid, data);
  }

  async offer(restart = false) {
    try {
      const o = await this.pc.createOffer({ iceRestart: restart });
      await this.pc.setLocalDescription(o);
      this.say({ offer: o.sdp, n: ++this.n });
    } catch (e) {
      console.warn('offer', e);
    }
  }

  async hear(d) {
    const pc = this.pc;
    try {
      if (d.offer && !this.first) {
        this.seen = d.n;
        await pc.setRemoteDescription({ type: 'offer', sdp: d.offer });
        if (!this.a) {
          for (const tr of pc.getTransceivers()) {
            tr.direction = 'sendrecv';
            if (tr.receiver.track.kind === 'audio') this.a = tr;
            else this.v = tr;
          }
          await this.tracks();
        }
        const an = await pc.createAnswer();
        await pc.setLocalDescription(an);
        this.say({ answer: an.sdp, n: d.n });
        await this.flush();
      } else if (d.answer && this.first) {
        if (d.n !== this.n || pc.signalingState !== 'have-local-offer') return;
        await pc.setRemoteDescription({ type: 'answer', sdp: d.answer });
        await this.flush();
      } else if (d.ice) {
        if (pc.remoteDescription) await pc.addIceCandidate(d.ice).catch(() => {});
        else this.ice.push(d.ice);
      } else if (d.again && this.first) await this.offer(true);
    } catch (e) {
      console.warn('signal', e);
    }
  }

  async flush() {
    for (const c of this.ice.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
  }

  tracks() {
    const { audio, video } = this.link.media;
    return Promise.all([this.a?.sender.replaceTrack(audio), this.v?.sender.replaceTrack(video)]).catch((e) => console.warn('track', e));
  }

  /** Less video for each partner when there are more of them: a phone sends every copy itself. */
  shape() {
    const s = this.v?.sender;
    if (!s?.getParameters) return;
    const p = s.getParameters();
    if (!p.encodings?.length) return;
    p.encodings[0].maxBitrate = (VIDEO_KBPS[this.link.peers.size + 1] || 190) * 1000;
    p.encodings[0].scaleResolutionDownBy = this.link.peers.size > 2 ? 1.6 : 1;
    s.setParameters(p).catch(() => {});
  }

  /** Not connected for a while: ask for a new way through. */
  mend() {
    if (this.up || Date.now() - this.since < 6000) return;
    this.since = Date.now();
    if (this.first) this.offer(true);
    else this.say({ again: true });
  }

  /** 0 to 1: how loud the partner is now. */
  level() {
    const s = this.up && this.a?.receiver.getSynchronizationSources?.()[0];
    return s?.audioLevel ?? 0;
  }

  /** How the connection runs, for the server's log when someone cannot hear. */
  async about() {
    const o = { to: this.id, state: this.pc.connectionState, route: '', heard: 0, sent: 0 };
    const all = await this.pc.getStats().catch(() => new Map());
    for (const s of all.values()) {
      if (s.type === 'inbound-rtp' && s.kind === 'audio') Object.assign(o, { got: s.packetsReceived || 0, heard: +(s.totalAudioEnergy || 0).toFixed(3) });
      if (s.type === 'media-source' && s.kind === 'audio') o.sent = +(s.totalAudioEnergy || 0).toFixed(3);
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') o.route = `${all.get(s.localCandidateId)?.candidateType}-${all.get(s.remoteCandidateId)?.candidateType}`;
    }
    return o;
  }

  close() {
    this.pc.onicecandidate = this.pc.ontrack = this.pc.onconnectionstatechange = null;
    this.pc.close();
  }
}

export class Link {
  peers = new Map();
  early = [];
  open = false;

  constructor({ media, send, onStream, onLink, onGone }) {
    Object.assign(this, { media, send, onStream, onLink, onGone, me: 0, ice: [] });
    setInterval(() => this.open && this.peers.forEach((p) => p.mend()), 2000);
  }

  /** The people of my room now; new page loads count as new people. */
  sync(others) {
    if (!this.open) return;
    for (const [id, p] of this.peers) if (!others.some((o) => o.id === id && o.cid === p.cid)) {
      p.close();
      this.peers.delete(id);
      this.onGone(id);
    }
    for (const o of others) if (!this.peers.has(o.id)) this.peers.set(o.id, new Peer(this, o.id, o.cid));
    for (const m of this.early.splice(0)) this.hear(m);
    this.peers.forEach((p) => p.up && p.shape());
  }

  hear(m) {
    const p = this.peers.get(m.from);
    if (p && p.cid === m.cid) {
      // One message after another, in the order they came.
      p.line = (p.line || Promise.resolve()).then(() => p.hear(m.data));
    } else if (this.early.push(m) > 300) this.early.shift();
  }

  tracks() {
    this.peers.forEach((p) => p.tracks());
  }

  stop() {
    this.open = false;
    this.peers.forEach((p) => p.close());
    this.peers.clear();
    this.onGone();
    this.early = [];
  }
}
