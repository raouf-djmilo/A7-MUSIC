// Modular Universal Link Downloader Feature Exports
export * from './types/universalDownload.types';
export * from './core/platformMetadata';
export * from './core/platformRegistry';
export * from './core/urlNormalizer';
export * from './core/transliteration';
export * from './core/qualityRanker';
export * from './core/musicMatcher';
export * from './core/sourceMetadataStore';
export * from './core/jsFallbackStorage';
export * from './core/downloadQueueManager';
export * from './core/downloadQueuePersistence';
export * from './core/useDownloadProgressStore';
export * from './core/mediaExportService';
export * from './core/remoteRules';

export * from './extractors/instagram.extractor';
export * from './extractors/facebook.extractor';

export * from './collections/collectionUrlDetector';
export * from './collections/appleMusicCollection.resolver';
export * from './collections/spotifyCollection.resolver';
export * from './collections/collectionResolver';
export * from './collections/collectionDownloadManager';

export { useClipboardLinkDetector } from './hooks/useClipboardLinkDetector';
export { useUniversalLinkDownloader } from './hooks/useUniversalLinkDownloader';

export { SmartLinkHubCard } from './components/SmartLinkHubCard';
export { LinkDownloaderModal } from './components/LinkDownloaderModal';
export { CompactQueuePill } from './components/CompactQueuePill';
export { DownloadedLiquidGlassBar } from './components/DownloadedLiquidGlassBar';
export { QueueManagerModal } from './components/QueueManagerModal';
export { ClipboardLinkPill } from './components/ClipboardLinkPill';
export { AdaptiveMediaSheet } from './components/AdaptiveMediaSheet';
export { CollectionDownloadSheet } from './components/CollectionDownloadSheet';
export { DownloadedVideoRow } from './components/DownloadedVideoRow';
export { DownloadedVideoPlayerModal } from './components/DownloadedVideoPlayerModal';
export { DownloadOptionsModal } from './components/DownloadOptionsModal';
