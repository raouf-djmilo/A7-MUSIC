import { useCallback, useMemo, useRef, useState } from 'react';
import * as Haptics from 'expo-haptics';
import { ToastManager } from '../../../components/InAppToast';
import {
  downloadService,
  isDownloadInterruptedError,
  useDownloadStore,
  type DownloadMediaMode,
} from '../../../services/downloadService';
import { useNetworkStore } from '../../../services/networkService';
import { universalDownloadQueue } from '../core/downloadQueueManager';
import { resolveAudioFallbackOn403 } from '../core/musicMatcher';
import { resolveMediaLink } from '../core/platformRegistry';
import { useDownloadProgressStore } from '../core/useDownloadProgressStore';
import { detectPlatformFromUrl, normalizeAndResolveUrl } from '../core/urlNormalizer';
import { startCollectionDownload } from '../collections/collectionDownloadManager';
import { resolveMediaCollection } from '../collections/collectionResolver';
import { detectCollectionUrl } from '../collections/collectionUrlDetector';
import type {
  DownloadSegmentTab,
  ResolvedLinkCollection,
  ResolvedLinkMedia,
  SaveDestination,
  VideoQualityVariant,
} from '../types/universalDownload.types';

export interface StartUniversalDownloadParams {
  media: ResolvedLinkMedia;
  mode: DownloadMediaMode;
  selectedVideoVariant?: VideoQualityVariant | null;
  saveDestination: SaveDestination;
}

export function useUniversalLinkDownloader(
  isAr: boolean,
  onDownloadCompleted?: (targetSegment: DownloadSegmentTab) => void
) {
  const isOnline = useNetworkStore((s) => s.isOnline);

  const [urlInput, setUrlInput] = useState('');
  const [isLinkModalVisible, setIsLinkModalVisible] = useState(false);
  const [isResolving, setIsResolving] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [resolvedMedia, setResolvedMedia] = useState<ResolvedLinkMedia | null>(null);
  const [isSheetVisible, setIsSheetVisible] = useState(false);
  const [resolvedCollection, setResolvedCollection] = useState<ResolvedLinkCollection | null>(null);
  const [isCollectionSheetVisible, setIsCollectionSheetVisible] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const detectedPlatform = useMemo(() => detectPlatformFromUrl(urlInput), [urlInput]);

  const openLinkModal = useCallback((prefillUrl?: string) => {
    setErrorMessage(null);
    if (typeof prefillUrl === 'string' && prefillUrl.trim()) {
      setUrlInput(prefillUrl.trim());
    }
    setIsLinkModalVisible(true);
  }, []);

  const cancelResolve = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setIsResolving(false);
    setStatusMessage('');
  }, []);

  const closeLinkModal = useCallback(() => {
    cancelResolve();
    setIsLinkModalVisible(false);
  }, [cancelResolve]);

  const analyzeUrl = useCallback(
    async (overrideUrl?: string) => {
      const target = (overrideUrl ?? urlInput).trim();
      if (!target) {
        setErrorMessage(isAr ? 'الرجاء لصق رابط أولاً.' : 'Please paste a link first.');
        return;
      }

      if (overrideUrl !== undefined) {
        setUrlInput(overrideUrl);
      }

      if (!isOnline) {
        setErrorMessage(
          isAr
            ? 'أنت في وضع الأوفلاين. اتصل بالإنترنت لتحليل الروابط.'
            : 'You are offline. Connect to the internet to analyze links.'
        );
        return;
      }

      // Cancel any previous in-flight resolve immediately
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;

      setIsResolving(true);
      setErrorMessage(null);
      setStatusMessage(
        isAr ? 'جاري التعرف على المنصة واستخراج الجودات...' : 'Detecting platform & fetching qualities...'
      );
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

      try {
        const normalized = await normalizeAndResolveUrl(target, controller.signal);
        if (controller.signal.aborted) return;

        const detectedCollection = detectCollectionUrl(normalized.finalUrl);
        if (detectedCollection) {
          const collectionResult = await resolveMediaCollection(target, {
            signal: controller.signal,
            preNormalized: normalized,
            preDetected: detectedCollection,
            onStatus: (ar, en) => {
              if (!controller.signal.aborted) {
                setStatusMessage(isAr ? ar : en);
              }
            },
          });

          if (controller.signal.aborted) return;

          setResolvedCollection(collectionResult);
          setIsLinkModalVisible(false);
          // Brief iOS modal dismiss gap prevents dual-Modal presentation lock
          setTimeout(() => {
            setIsCollectionSheetVisible(true);
          }, 120);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
          return;
        }

        const result = await resolveMediaLink(normalized.finalUrl, {
          signal: controller.signal,
          onStatus: (ar, en) => {
            if (!controller.signal.aborted) {
              setStatusMessage(isAr ? ar : en);
            }
          },
        });

        if (controller.signal.aborted) return;

        setResolvedMedia(result);
        setIsLinkModalVisible(false);
        setTimeout(() => {
          setIsSheetVisible(true);
        }, 120);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      } catch (err: any) {
        if (controller.signal.aborted) return;
        const msg =
          typeof err?.message === 'string' && err.message.trim()
            ? err.message
            : isAr
              ? 'تعذر تحليل هذا الرابط حالياً.'
              : 'Could not analyze this link right now.';
        setErrorMessage(msg);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsResolving(false);
          setStatusMessage('');
        }
      }
    },
    [urlInput, isOnline, isAr]
  );

  const closeSheet = useCallback(() => {
    setIsSheetVisible(false);
  }, []);

  const closeCollectionSheet = useCallback(() => {
    setIsCollectionSheetVisible(false);
  }, []);

  const clearInput = useCallback(() => {
    cancelResolve();
    setUrlInput('');
    setErrorMessage(null);
  }, [cancelResolve]);

  const startDownload = useCallback(
    async ({ media, mode, selectedVideoVariant, saveDestination }: StartUniversalDownloadParams) => {
      setIsSheetVisible(false);
      setUrlInput('');
      setErrorMessage(null);

      const videoCandList = selectedVideoVariant
        ? [selectedVideoVariant.candidate, ...(selectedVideoVariant.fallbackCandidates || [])]
        : media.videoVariants[0]
          ? [media.videoVariants[0].candidate, ...(media.videoVariants[0].fallbackCandidates || [])]
          : [];

      const audioCandList = media.bestAudio?.candidates || [];
      const matchedYoutubeId =
        media.bestAudio?.matchedYoutubeId ||
        (media.platform === 'youtube' || media.platform === 'youtube_music'
          ? media.contentId
          : undefined);

      // Avoid resetting progress if this exact item is already queued or actively downloading
      const existingActive = useDownloadStore.getState().activeDownloads[media.contentId];
      if (
        existingActive &&
        (existingActive.status === 'probing' || existingActive.status === 'downloading')
      ) {
        ToastManager.show({
          title: isAr ? 'قيد التحميل بالفعل' : 'Already Downloading',
          subtitle: media.title,
          icon: 'time-outline',
          duration: 1800,
        });
        return;
      }

      // Register item cleanly in isolated 250ms progress store at 0 ("Finding best stream...")
      // without flooding global useDownloadStore subscribers
      useDownloadProgressStore.getState().pushThrottledProgress(
        media.contentId,
        {
          title: media.title,
          artist: media.artist,
          thumbnail: media.thumbnail || '',
          progress: 0,
          totalBytes: 0,
          writtenBytes: 0,
          status: 'probing',
        },
        true
      );

      ToastManager.show({
        title: isAr ? 'أُضيف إلى التحميلات' : 'Download Started',
        subtitle:
          mode === 'audio'
            ? `${media.title} • ${media.bestAudio?.label || 'AAC Master'}`
            : `${media.title} • ${selectedVideoVariant?.shortLabel || 'HD'}`,
        icon: 'arrow-down-circle-outline',
        duration: 2100,
      });

      try {
        const res = await universalDownloadQueue.enqueue(media.contentId, () =>
          downloadService.downloadResolvedMedia({
            contentId: media.contentId,
            platform: media.platform,
            sourceUrl: media.canonicalUrl || media.sourceUrl,
            contentKind: media.contentKind,
            title: media.title,
            artist: media.artist,
            album: media.album,
            thumbnail: media.thumbnail,
            durationMs: media.durationMs,
            mode,
            saveDestination,
            bitrateLabel: media.bestAudio?.label || 'AAC Master',
            videoQualityLabel: selectedVideoVariant?.label || media.videoVariants[0]?.label,
            matchedYoutubeId,
            audioCandidates: audioCandList,
            videoCandidates: videoCandList,
            onUrlExpired: async () => {
              const refreshed = await resolveMediaLink(media.canonicalUrl || media.sourceUrl, {
                bypassCache: true,
              }).catch(() => null);
              if (!refreshed) return null;
              const matchingVideo =
                refreshed.videoVariants.find(
                  (v) => selectedVideoVariant && v.height === selectedVideoVariant.height
                ) || refreshed.videoVariants[0];
              return {
                audioCandidates: refreshed.bestAudio?.candidates || [],
                videoCandidates: matchingVideo
                  ? [matchingVideo.candidate, ...(matchingVideo.fallbackCandidates || [])]
                  : [],
              };
            },
            onAudio403Fallback:
              mode === 'audio'
                ? async () =>
                    resolveAudioFallbackOn403({
                      title: media.title,
                      artist: media.artist,
                      durationMs: media.durationMs,
                      youtubeId: matchedYoutubeId,
                    })
                : undefined,
          })
        );

        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        const targetTab: DownloadSegmentTab =
          mode === 'video'
            ? 'videos'
            : media.platform === 'youtube' || media.platform === 'youtube_music'
              ? 'app_music'
              : 'imported';

        if (saveDestination === 'both' && (res.savedToPhotos || res.exportedToFiles)) {
          ToastManager.show({
            title:
              res.savedToPhotos && res.exportedToFiles
                ? isAr
                  ? 'تم الحفظ في الصور والملفات'
                  : 'Saved to Photos & Files'
                : res.savedToPhotos
                  ? isAr
                    ? 'تم الحفظ في الصور'
                    : 'Saved to Photos'
                  : isAr
                    ? 'تم الحفظ في الملفات'
                    : 'Saved to Files',
            subtitle: media.title,
            icon: 'layers-outline',
            duration: 2800,
          });
          onDownloadCompleted?.(targetTab);
        } else if (saveDestination === 'files' && res.exportedToFiles) {
          ToastManager.show({
            title: isAr ? 'تم الحفظ في تطبيق الملفات' : 'Saved to Files (A7 MUSIC)',
            subtitle: media.title,
            icon: 'folder-outline',
            duration: 2600,
          });
        } else if (saveDestination === 'photos' && res.savedToPhotos) {
          ToastManager.show({
            title: isAr ? 'تم الحفظ في معرض الصور' : 'Saved to Photos',
            subtitle: media.title,
            icon: 'images-outline',
            duration: 2800,
          });
        } else {
          ToastManager.show({
            title: isAr ? 'اكتمل التنزيل بنجاح' : 'Download Complete',
            subtitle:
              mode === 'audio'
                ? isAr
                  ? `أُضيف إلى قسم الموسيقى • ${media.title}`
                  : `Added to Music • ${media.title}`
                : isAr
                  ? `أُضيف إلى قسم الفيديوهات • ${media.title}`
                  : `Added to Videos • ${media.title}`,
            icon: 'checkmark-circle',
            duration: 2600,
          });
          onDownloadCompleted?.(targetTab);
        }
      } catch (err: any) {
        if (isDownloadInterruptedError(err)) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        ToastManager.show({
          title: isAr ? 'فشل التنزيل' : 'Download Failed',
          subtitle: String(err?.message || (isAr ? 'حاول مرة أخرى' : 'Please try again')),
          icon: 'alert-circle-outline',
          duration: 3200,
        });
      }
    },
    [isAr, onDownloadCompleted]
  );

  const startCollectionDownloadAction = useCallback(
    async ({
      collection,
      selectedTrackIds,
    }: {
      collection: ResolvedLinkCollection;
      selectedTrackIds: string[];
    }) => {
      setIsCollectionSheetVisible(false);
      setUrlInput('');
      setErrorMessage(null);

      try {
        const isPlaylist = collection.collectionType === 'playlist';
        const kickoff = await startCollectionDownload({
          collection,
          selectedTrackIds,
          onBatchFinished: ({ completedCount, skippedCount, failedCount }) => {
            const totalSaved = completedCount + skippedCount;
            Haptics.notificationAsync(
              totalSaved > 0
                ? Haptics.NotificationFeedbackType.Success
                : Haptics.NotificationFeedbackType.Warning
            ).catch(() => {});

            if (totalSaved > 0) {
              ToastManager.show({
                title: isPlaylist
                  ? isAr
                    ? 'اكتمل تحميل القائمة'
                    : 'Playlist Download Complete'
                  : isAr
                    ? 'اكتمل تحميل الألبوم'
                    : 'Album Download Complete',
                subtitle:
                  failedCount > 0
                    ? isAr
                      ? `${collection.title} • تم حفظ ${totalSaved} (تعذر ${failedCount})`
                      : `${collection.title} • Saved ${totalSaved} (${failedCount} failed)`
                    : isAr
                      ? `${collection.title} • ${totalSaved} أغنية جاهزة أوفلاين`
                      : `${collection.title} • ${totalSaved} songs ready offline`,
                icon: 'checkmark-circle',
                duration: 3200,
              });
              onDownloadCompleted?.('imported');
            }
          },
        });

        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        const libraryTargetAr = isPlaylist ? 'المكتبة ← قوائم التشغيل' : 'المكتبة ← الألبومات';
        const libraryTargetEn = isPlaylist ? 'Library → Playlists' : 'Library → Albums';

        ToastManager.show({
          title: isPlaylist
            ? isAr
              ? 'أُضيفت القائمة إلى مكتبتك'
              : 'Playlist Added to Library'
            : isAr
              ? 'أُضيف الألبوم إلى مكتبتك'
              : 'Album Added to Library',
          subtitle:
            kickoff.queuedCount > 0
              ? isAr
                ? `${libraryTargetAr} • جاري تحميل ${kickoff.queuedCount} أغنية بالتسلسل`
                : `${libraryTargetEn} • Queued ${kickoff.queuedCount} songs (1-by-1)`
              : isAr
                ? `${libraryTargetAr} • جميع الأغاني محمّلة بالفعل`
                : `${libraryTargetEn} • All tracks already offline`,
          icon: isPlaylist ? 'list-circle-outline' : 'disc-outline',
          duration: 3000,
        });
        onDownloadCompleted?.('imported');
      } catch (err: any) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        ToastManager.show({
          title: isAr ? 'تعذر بدء تحميل المجموعة' : 'Could Not Start Download',
          subtitle: String(err?.message || ''),
          icon: 'alert-circle-outline',
          duration: 3000,
        });
      }
    },
    [isAr, onDownloadCompleted]
  );

  return {
    urlInput,
    setUrlInput,
    isLinkModalVisible,
    openLinkModal,
    closeLinkModal,
    detectedPlatform,
    isResolving,
    statusMessage,
    errorMessage,
    resolvedMedia,
    isSheetVisible,
    resolvedCollection,
    isCollectionSheetVisible,
    analyzeUrl,
    cancelResolve,
    closeSheet,
    closeCollectionSheet,
    clearInput,
    startDownload,
    startCollectionDownloadAction,
  };
}
