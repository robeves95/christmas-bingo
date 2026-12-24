// The small part of YouTube's player that the jukebox uses.
export interface YTPlayer {
  loadVideoById(id: string): void;
  cuePlaylist(o: { list: string; listType: 'playlist' }): void;
  getPlaylist(): string[] | null;
  playVideo(): void;
  pauseVideo(): void;
  setVolume(v: number): void;
  unMute(): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  stopVideo(): void;
  /** Not in YouTube's documentation, but it is how captions are switched off. */
  unloadModule?(name: string): void;
  destroy(): void;
}
interface YTApi {
  Player: new (el: HTMLElement, o: {
    width?: string | number; height?: string | number; videoId?: string;
    playerVars?: Record<string, string | number>;
    events?: { onReady?: () => void; onStateChange?: (e: { data: number }) => void; onError?: (e: { data: number }) => void };
  }) => YTPlayer;
}
declare global { interface Window { YT?: YTApi; onYouTubeIframeAPIReady?: () => void } }

let loading: Promise<YTApi> | null = null;
export function youtube(): Promise<YTApi> {
  loading ??= new Promise((resolve) => {
    if (window.YT?.Player) { resolve(window.YT); return; }
    const before = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { before?.(); resolve(window.YT!); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(s);
  });
  return loading;
}
