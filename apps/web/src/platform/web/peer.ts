/**
 * The direct line between two of the listener's devices, in the same network: WebRTC's data channel. There is no server
 * in it, not even one that tells a device its address: so it works within one network only, and nobody else hears of it.
 */
import type { MakePeer } from '../../core/link/meeting';

/** The addresses of this device are there at once. Where not, those that came by then have to do. */
const GATHER_MS = 1_500;
const CHANNEL = 'bard';

export const hasPeers = (): boolean => typeof RTCPeerConnection === 'function';

export const webPeer: MakePeer = (on) => {
  const pc = new RTCPeerConnection({ iceServers: [] });
  // Agreed on by both, so that none has to be announced.
  const channel = pc.createDataChannel(CHANNEL, { negotiated: true, id: 0 });
  let isOver = false;
  const over = (): void => {
    if (isOver) return;
    isOver = true;
    pc.close();
    on.onClosed();
  };
  channel.onopen = () => void (!isOver && on.onOpen());
  channel.onmessage = ({ data }) => void (!isOver && typeof data === 'string' && on.onText(data));
  channel.onclose = over;
  pc.onconnectionstatechange = () => void (pc.connectionState === 'failed' && over());

  /** What the other side is told: with all addresses, as it is told only once. */
  async function gathered(): Promise<string> {
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, GATHER_MS);
        pc.addEventListener('icegatheringstatechange', () => {
          if (pc.iceGatheringState !== 'complete') return;
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return pc.localDescription!.sdp;
  }

  return {
    async offer() {
      await pc.setLocalDescription(await pc.createOffer());
      return gathered();
    },
    async answer(offer) {
      await pc.setRemoteDescription({ type: 'offer', sdp: offer });
      await pc.setLocalDescription(await pc.createAnswer());
      return gathered();
    },
    accept: (answer) => pc.setRemoteDescription({ type: 'answer', sdp: answer }),
    send(text) {
      if (isOver || channel.readyState !== 'open') return false;
      try {
        channel.send(text);
        return true;
      } catch {
        return false;
      }
    },
    close() {
      isOver = true;
      pc.close();
    },
  };
};
