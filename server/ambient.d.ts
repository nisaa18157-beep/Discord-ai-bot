declare module 'opusscript' {
  export default class OpusScript {
    static Application: {
      VOIP: number;
      AUDIO: number;
      RESTRICTED_LOWDELAY: number;
    };
    constructor(samplingRate: number, channels: number, application: number);
    encode(buffer: Buffer, frameSize: number): Buffer;
    decode(buffer: Buffer): Buffer;
    delete(): void;
  }
}

declare module 'google-tts-api' {
  export function getAudioUrl(
    text: string,
    options?: { lang?: string; slow?: boolean; host?: string; timeout?: number }
  ): string;
  export function getAudioBase64(
    text: string,
    options?: { lang?: string; slow?: boolean; host?: string; timeout?: number }
  ): Promise<string>;
  export function getAllAudioBase64(
    text: string,
    options?: {
      lang?: string;
      slow?: boolean;
      host?: string;
      timeout?: number;
      splitPunct?: string;
    }
  ): Promise<Array<{ shortText: string; base64: string }>>;
}

declare module 'ffmpeg-static' {
  const path: string | null;
  export default path;
}
