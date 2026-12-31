import type { BlockCategory, BlockRuleKind } from "./enums.js";

export interface PresetBlockRuleSeed {
  kind: BlockRuleKind;
  pattern: string;
  category: BlockCategory;
  isEnabled: boolean;
  note?: string;
}

export const DEFAULT_PRESET_RULES: PresetBlockRuleSeed[] = [
  // Social Media
  { kind: "domain", pattern: "instagram.com", category: "social_media", isEnabled: true },
  { kind: "domain", pattern: "tiktok.com", category: "social_media", isEnabled: true },
  { kind: "domain", pattern: "x.com", category: "social_media", isEnabled: true },
  { kind: "domain", pattern: "twitter.com", category: "social_media", isEnabled: true },
  { kind: "domain", pattern: "facebook.com", category: "social_media", isEnabled: true },
  { kind: "domain", pattern: "threads.net", category: "social_media", isEnabled: true },
  { kind: "domain", pattern: "pinterest.com", category: "social_media", isEnabled: true },
  { kind: "app", pattern: "Discord.exe", category: "social_media", isEnabled: true },

  // Video & Streaming
  { kind: "domain", pattern: "youtube.com", category: "video_streaming", isEnabled: true },
  { kind: "domain", pattern: "twitch.tv", category: "video_streaming", isEnabled: true },
  { kind: "domain", pattern: "netflix.com", category: "video_streaming", isEnabled: true },
  { kind: "domain", pattern: "disneyplus.com", category: "video_streaming", isEnabled: true },
  { kind: "domain", pattern: "primevideo.com", category: "video_streaming", isEnabled: true },
  { kind: "domain", pattern: "kick.com", category: "video_streaming", isEnabled: true },

  // Gaming
  { kind: "domain", pattern: "store.steampowered.com", category: "gaming", isEnabled: true },
  { kind: "domain", pattern: "steamcommunity.com", category: "gaming", isEnabled: true },
  { kind: "app", pattern: "steam.exe", category: "gaming", isEnabled: true },
  { kind: "app", pattern: "EpicGamesLauncher.exe", category: "gaming", isEnabled: true },
  { kind: "app", pattern: "RiotClientServices.exe", category: "gaming", isEnabled: true },

  // News & Forums
  { kind: "domain", pattern: "reddit.com", category: "news_forums", isEnabled: true },
  { kind: "domain", pattern: "9gag.com", category: "news_forums", isEnabled: true },

  // Default Standing Allowances (Music)
  {
    kind: "allowance",
    pattern: "Spotify.exe",
    category: "music_audio",
    isEnabled: true,
    note: "Standing allowance for background music desktop app",
  },
  {
    kind: "allowance",
    pattern: "open.spotify.com",
    category: "music_audio",
    isEnabled: true,
    note: "Standing allowance for Spotify web player",
  },
  {
    kind: "allowance",
    pattern: "music.youtube.com",
    category: "music_audio",
    isEnabled: true,
    note: "Standing allowance for YouTube Music while youtube.com remains blocked",
  },
];

export const KNOWN_BROWSER_BINARIES = [
  "chrome.exe",
  "msedge.exe",
  "brave.exe",
  "firefox.exe",
  "opera.exe",
  "vivaldi.exe",
  "arc.exe",
] as const;
