type TrackKind = "audio" | "video" | string;

export interface LiveKitConnectOptions {
  serverUrl: string;
  token: string;
  localVideo?: HTMLVideoElement | null;
  onRemoteStream?: (identity: string, stream: MediaStream, kind: TrackKind) => void;
  onParticipantLeft?: (identity: string) => void;
}

export class LiveKitRoomClient {
  private room: any = null;
  private localStream: MediaStream | null = null;
  private remoteStreams = new Map<string, MediaStream>();

  async connect(options: LiveKitConnectOptions) {
    if (this.room) {
      return;
    }

    const livekit = await import("livekit-client");
    const Room = (livekit as any).Room;
    const RoomEvent = (livekit as any).RoomEvent;

    const room = new Room({
      adaptiveStream: true,
      dynacast: true,
      publishDefaults: {
        simulcast: true,
        videoCodec: "vp8"
      }
    });
    this.room = room;

    room.on(RoomEvent.TrackSubscribed, (track: any, _publication: any, participant: any) => {
      const stream = this.ensureRemoteStream(participant.identity);
      const mediaTrack = track.mediaStreamTrack;
      if (mediaTrack && !stream.getTracks().includes(mediaTrack)) {
        stream.addTrack(mediaTrack);
      }
      options.onRemoteStream?.(participant.identity, stream, track.kind);
    });

    room.on(RoomEvent.TrackUnsubscribed, (track: any, _publication: any, participant: any) => {
      const stream = this.remoteStreams.get(participant.identity);
      const mediaTrack = track.mediaStreamTrack;
      if (stream && mediaTrack) {
        stream.removeTrack(mediaTrack);
      }
    });

    room.on(RoomEvent.ParticipantDisconnected, (participant: any) => {
      this.remoteStreams.delete(participant.identity);
      options.onParticipantLeft?.(participant.identity);
    });

    await room.connect(options.serverUrl, options.token);
    await room.localParticipant.setMicrophoneEnabled(true);
    await room.localParticipant.setCameraEnabled(true);
    this.refreshLocalStream();
    this.attachLocalVideo(options.localVideo);
  }

  attachLocalVideo(video?: HTMLVideoElement | null) {
    if (!video || !this.localStream) {
      return;
    }
    video.muted = true;
    video.srcObject = this.localStream;
    void video.play().catch(() => {});
  }

  attachRemoteVideo(identity: string, video?: HTMLVideoElement | null) {
    if (!video) {
      return;
    }
    const stream = this.remoteStreams.get(identity);
    if (!stream) {
      return;
    }
    video.srcObject = stream;
    void video.play().catch(() => {});
  }

  getLocalStream() {
    return this.localStream;
  }

  getRemoteStream(identity: string) {
    return this.remoteStreams.get(identity) ?? null;
  }

  async setMicrophoneEnabled(enabled: boolean) {
    await this.room?.localParticipant?.setMicrophoneEnabled?.(enabled);
    this.refreshLocalStream();
  }

  async setCameraEnabled(enabled: boolean) {
    await this.room?.localParticipant?.setCameraEnabled?.(enabled);
    this.refreshLocalStream();
  }

  close() {
    try {
      this.room?.disconnect?.();
    } finally {
      this.room = null;
      this.localStream = null;
      this.remoteStreams.clear();
    }
  }

  private ensureRemoteStream(identity: string) {
    let stream = this.remoteStreams.get(identity);
    if (!stream) {
      stream = new MediaStream();
      this.remoteStreams.set(identity, stream);
    }
    return stream;
  }

  private refreshLocalStream() {
    const participant = this.room?.localParticipant;
    if (!participant) {
      return;
    }
    const stream = new MediaStream();
    for (const publication of participant.trackPublications?.values?.() ?? []) {
      const mediaTrack = publication.track?.mediaStreamTrack;
      if (mediaTrack) {
        stream.addTrack(mediaTrack);
      }
    }
    this.localStream = stream;
  }
}
// 注：1:1 房间号统一用 rtc/types 的 buildP2PRoomId（与后端 p2pRoomId 同口径），此处不再重复定义。
