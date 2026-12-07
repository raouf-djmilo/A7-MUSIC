import React from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  downloadService,
  DownloadedTrack,
  DownloadMediaMode,
  resolveDownloadedMediaMode,
  useDownloadStore,
} from '../../../services/downloadService';
import { getUniversalStudioArtwork } from '../../../utils/artworkHelper';
import { cleanArtistName } from '../../../services/youtubeMusicService';
import { isValidYouTubeId } from '../../../services/streamProbeService';
import { ToastManager } from '../../../components/InAppToast';
import { shareLocalMediaFile } from '../core/mediaExportService';
import type { Track } from '../../../store/useAudioStore';

interface DownloadOptionsModalProps {
  visible: boolean;
  onClose: () => void;
  track: Track | null;
  sourceContext: 'music' | 'video';
  downloadedTrack?: DownloadedTrack | null;
  isDark: boolean;
  isAr: boolean;
  onSelectDownload: (mode: DownloadMediaMode) => void;
  onSelectRemove: (removeMode: 'audio' | 'video' | 'all') => void;
}

let cachedGlassSupport: boolean | null = null;
const supportsNativeGlass = (): boolean => {
  if (cachedGlassSupport !== null) return cachedGlassSupport;
  if (Platform.OS !== 'ios') {
    cachedGlassSupport = false;
    return false;
  }
  try {
    cachedGlassSupport =
      typeof isLiquidGlassAvailable === 'function' && isLiquidGlassAvailable();
  } catch {
    cachedGlassSupport = false;
  }
  return cachedGlassSupport;
};

/**
 * Minimal Apple Liquid Glass Download Window:
 * - Pure translucent frost & hairline rows without loud multi-color blocks
 * - Always offers clear mode selection (Full Audio+Video / Music Only / Video Only)
 * - Supports live Pause / Resume / Cancel for in-progress downloads
 */
export const DownloadOptionsModal: React.FC<DownloadOptionsModalProps> = React.memo(
  ({
    visible,
    onClose,
    track,
    downloadedTrack,
    isDark,
    isAr,
    onSelectDownload,
    onSelectRemove,
  }) => {
    const insets = useSafeAreaInsets();
    const { width, height } = useWindowDimensions();
    const isLandscape = width > height;
    const activeState = useDownloadStore((s) =>
      track?.videoId ? s.activeDownloads[track.videoId] : undefined
    );

    if (!visible || !track) return null;

    const currentMode = downloadedTrack ? resolveDownloadedMediaMode(downloadedTrack) : null;
    const hasAudio = Boolean(downloadedTrack?.audioLocalUri);
    const hasVideo = Boolean(downloadedTrack?.videoLocalUri);
    const isFull = hasAudio && hasVideo;
    const isExternalSource = Boolean(track?.videoId && !isValidYouTubeId(track.videoId));

    const isInFlight =
      activeState?.status === 'probing' || activeState?.status === 'downloading';
    const isPaused = activeState?.status === 'paused';
    const pct = Math.round((activeState?.progress || 0) * 100);

    const artworkUri =
      downloadedTrack?.artworkLocalUri ||
      getUniversalStudioArtwork(track.thumbnail, track.title, track.artist, track.videoId) ||
      track.thumbnail ||
      undefined;

    const rowDir = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    const primaryText = isDark ? '#FFFFFF' : '#0F172A';
    const secondaryText = isDark ? 'rgba(255, 255, 255, 0.58)' : 'rgba(15, 23, 42, 0.56)';
    const hairline = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.10)';
    const blueSky = isDark ? '#38BDF8' : '#0EA5E9';
    const dangerColor = '#EF4444';
    const useNativeGlass = supportsNativeGlass();

    const modeSummary = downloadedTrack
      ? currentMode === 'full'
        ? isAr
          ? `موسيقى + فيديو • ${downloadedTrack.fileSizeMB}`
          : `Music + Video • ${downloadedTrack.fileSizeMB}`
        : currentMode === 'video'
          ? isAr
            ? `فيديو فقط • ${downloadedTrack.fileSizeMB}`
            : `Video Only • ${downloadedTrack.fileSizeMB}`
          : isAr
            ? `موسيقى فقط • ${downloadedTrack.fileSizeMB}`
            : `Music Only • ${downloadedTrack.fileSizeMB}`
      : isInFlight
        ? isAr
          ? `جاري التحميل... ${pct}%`
          : `Downloading... ${pct}%`
        : isPaused
          ? isAr
            ? `متوقف مؤقتاً • ${pct}%`
            : `Paused • ${pct}%`
          : null;

    const renderOptionRow = (opts: {
      key: string;
      icon: keyof typeof Ionicons.glyphMap;
      title: string;
      subtitle: string;
      tint?: string;
      showDivider?: boolean;
      onPress: () => void;
    }) => (
      <View key={opts.key}>
        <TouchableOpacity
          activeOpacity={0.68}
          onPress={() => {
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => { });
            opts.onPress();
          }}
          style={[styles.menuRow, { flexDirection: rowDir }]}
        >
          <Ionicons
            name={opts.icon}
            size={22}
            color={opts.tint || primaryText}
            style={styles.menuIcon}
          />
          <View style={styles.menuBody}>
            <Text
              style={[
                styles.menuTitle,
                { color: opts.tint || primaryText, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {opts.title}
            </Text>
            <Text
              style={[
                styles.menuSub,
                { color: secondaryText, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {opts.subtitle}
            </Text>
          </View>
        </TouchableOpacity>
        {opts.showDivider !== false && (
          <View style={[styles.hairline, { backgroundColor: hairline }]} />
        )}
      </View>
    );

    return (
      <Modal
        visible={visible}
        transparent
        animationType="fade"
        statusBarTranslucent
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={onClose}
      >
        <Pressable style={styles.backdrop} onPress={onClose}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={[
              styles.sheetWrap,
              {
                maxWidth: isLandscape ? 420 : 440,
                paddingBottom: Math.max(insets.bottom, 16) + 6,
              },
            ]}
          >
            <View style={[styles.glassShell, { borderColor: hairline }]}>
              {/* 1. Soft Gaussian Blur */}
              <BlurView
                intensity={Platform.OS === 'ios' ? (useNativeGlass ? 48 : 74) : 44}
                tint={
                  Platform.OS === 'ios'
                    ? isDark
                      ? 'systemThinMaterialDark'
                      : 'systemThinMaterialLight'
                    : isDark
                      ? 'dark'
                      : 'light'
                }
                style={StyleSheet.absoluteFill}
              />

              {/* 2. Native Apple Liquid Glass Layer or Calibrated Monochrome Veil */}
              {useNativeGlass ? (
                <GlassView
                  glassEffectStyle="regular"
                  isInteractive={false}
                  tintColor={isDark ? 'rgba(22, 24, 30, 0.34)' : 'rgba(255, 255, 255, 0.56)'}
                  colorScheme={isDark ? 'dark' : 'light'}
                  style={StyleSheet.absoluteFill}
                />
              ) : (
                <View
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      backgroundColor: isDark
                        ? 'rgba(22, 25, 34, 0.86)'
                        : 'rgba(248, 250, 252, 0.90)',
                    },
                  ]}
                />
              )}

              {/* 3. Subtle Specular Edge Kiss */}
              <LinearGradient
                colors={
                  isDark
                    ? ['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.01)', 'rgba(0,0,0,0.08)']
                    : ['rgba(255,255,255,0.65)', 'rgba(255,255,255,0.12)', 'rgba(15,23,42,0.04)']
                }
                locations={[0, 0.45, 1]}
                style={StyleSheet.absoluteFill}
                pointerEvents="none"
              />

              <View style={styles.innerContent}>
                {/* Header */}
                <View style={[styles.headerRow, { flexDirection: rowDir }]}>
                  <View style={[styles.coverBox, { borderColor: hairline }]}>
                    {artworkUri ? (
                      <Image
                        source={{ uri: artworkUri }}
                        style={styles.coverImg}
                        contentFit="cover"
                      />
                    ) : (
                      <View style={styles.coverFallback}>
                        <Ionicons name="musical-note" size={20} color={secondaryText} />
                      </View>
                    )}
                  </View>

                  <View style={styles.headerMeta}>
                    <Text
                      style={[
                        styles.trackTitle,
                        { color: primaryText, textAlign, writingDirection },
                      ]}
                      numberOfLines={1}
                    >
                      {track.title}
                    </Text>
                    <Text
                      style={[
                        styles.trackArtist,
                        { color: secondaryText, textAlign, writingDirection },
                      ]}
                      numberOfLines={1}
                    >
                      {cleanArtistName(track.artist || '') || track.artist}
                    </Text>
                    {Boolean(modeSummary) && (
                      <Text
                        style={[
                          styles.statusMeta,
                          { color: blueSky, textAlign, writingDirection },
                        ]}
                        numberOfLines={1}
                      >
                        {modeSummary}
                      </Text>
                    )}
                  </View>

                  <TouchableOpacity
                    onPress={onClose}
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    style={styles.closeBtn}
                  >
                    <Ionicons name="close" size={20} color={secondaryText} />
                  </TouchableOpacity>
                </View>

                <View style={[styles.headerDivider, { backgroundColor: hairline }]} />

                {/* Active or Paused Download Controls */}
                {(isInFlight || isPaused) ? (
                  <View>
                    {isInFlight
                      ? renderOptionRow({
                        key: 'pause-dl',
                        icon: 'pause-circle-outline',
                        title: isAr ? 'إيقاف التحميل مؤقتاً' : 'Pause Download',
                        subtitle: isAr
                          ? `تم تحميل ${pct}% — يمكنك الاستئناف لاحقاً`
                          : `${pct}% completed — resume anytime`,
                        tint: blueSky,
                        onPress: () => {
                          downloadService.pauseDownload(track.videoId);
                          onClose();
                        },
                      })
                      : renderOptionRow({
                        key: 'resume-dl',
                        icon: 'play-circle-outline',
                        title: isAr ? 'استئناف التحميل' : 'Resume Download',
                        subtitle: isAr
                          ? `متوقف عند ${pct}% — اضغط للإكمال`
                          : `Paused at ${pct}% — tap to continue`,
                        tint: blueSky,
                        onPress: () => {
                          downloadService.resumeDownload(track.videoId).catch(() => { });
                          onClose();
                        },
                      })}
                    {renderOptionRow({
                      key: 'cancel-dl',
                      icon: 'close-circle-outline',
                      title: isAr ? 'إلغاء التحميل' : 'Cancel Download',
                      subtitle: isAr ? 'إيقاف وحذف الملف المؤقت' : 'Stop and remove temporary file',
                      tint: dangerColor,
                      showDivider: false,
                      onPress: () => {
                        downloadService.cancelDownload(track.videoId);
                        onClose();
                      },
                    })}
                  </View>
                ) : !downloadedTrack ? (
                  /* Fresh Download Mode Picker (All 3 clear options in pure Liquid Glass) */
                  <View>
                    {renderOptionRow({
                      key: 'mode-full',
                      icon: 'layers-outline',
                      title: isAr ? 'موسيقى + فيديو' : 'Music + Video',
                      subtitle: isAr
                        ? 'تشغيل الصوت والفيديو معاً أوفلاين'
                        : 'Save both audio and video offline',
                      tint: blueSky,
                      onPress: () => {
                        onClose();
                        onSelectDownload('full');
                      },
                    })}
                    {renderOptionRow({
                      key: 'mode-audio',
                      icon: 'musical-notes-outline',
                      title: isAr ? 'موسيقى فقط' : 'Music Only',
                      subtitle: isAr
                        ? 'حجم خفيف للاستماع بدون إنترنت'
                        : 'Compact audio with studio artwork',
                      onPress: () => {
                        onClose();
                        onSelectDownload('audio');
                      },
                    })}
                    {renderOptionRow({
                      key: 'mode-video',
                      icon: 'videocam-outline',
                      title: isAr ? 'فيديو فقط' : 'Video Only',
                      subtitle: isAr
                        ? 'تشغيل الفيديو بالصوت أوفلاين'
                        : 'Offline video playback',
                      showDivider: false,
                      onPress: () => {
                        onClose();
                        onSelectDownload('video');
                      },
                    })}
                  </View>
                ) : !isFull ? (
                  /* Partially Downloaded -> Complete Full (YouTube), Save to Photos / Share, or Remove */
                  <View>
                    {!isExternalSource && renderOptionRow({
                      key: 'upgrade-full',
                      icon: hasVideo ? 'musical-notes-outline' : 'videocam-outline',
                      title: hasVideo
                        ? isAr
                          ? 'إضافة الموسيقى فقط'
                          : 'Add Music Only'
                        : isAr
                          ? 'إضافة الفيديو'
                          : 'Add Video',
                      subtitle: isAr
                        ? 'ترقية إلى نسخة موسيقى + فيديو'
                        : 'Upgrade to Music + Video offline',
                      tint: blueSky,
                      onPress: () => {
                        onClose();
                        onSelectDownload('full');
                      },
                    })}
                    {hasVideo && downloadedTrack && renderOptionRow({
                      key: 'export-photos',
                      icon: 'images-outline',
                      title: isAr ? 'حفظ الفيديو في معرض الصور' : 'Save Video to iPhone Photos',
                      subtitle: isAr ? 'نسخ الملف إلى ألبوم الكاميرا' : 'Export directly to Camera Roll',
                      tint: blueSky,
                      onPress: () => {
                        const target = downloadedTrack;
                        onClose();
                        downloadService
                          .exportDownloadedVideoToPhotos(target)
                          .then(() => {
                            ToastManager.show({
                              title: isAr ? 'تم الحفظ في معرض الصور' : 'Saved to iPhone Photos',
                              subtitle: target.title,
                              icon: 'images-outline',
                              duration: 2400,
                            });
                          })
                          .catch((err) => {
                            ToastManager.show({
                              title: isAr ? 'تعذر الحفظ في الصور' : 'Could Not Save to Photos',
                              subtitle: String(err?.message || ''),
                              icon: 'alert-circle-outline',
                              duration: 2800,
                            });
                          });
                      },
                    })}
                    {downloadedTrack && renderOptionRow({
                      key: 'share-external',
                      icon: 'folder-outline',
                      title: isAr ? 'حفظ في الملفات / مشاركة' : 'Save to Files / Share',
                      subtitle: isAr ? 'حفظ في تطبيق الملفات أو iCloud أو المشاركة' : 'Export to iPhone Files, iCloud, or Share',
                      onPress: () => {
                        const uri = downloadedTrack.videoLocalUri || downloadedTrack.audioLocalUri;
                        const mime = downloadedTrack.videoLocalUri
                          ? 'video/mp4'
                          : downloadedTrack.audioLocalUri?.endsWith('.mp3')
                            ? 'audio/mpeg'
                            : 'audio/mp4';
                        onClose();
                        if (uri) {
                          shareLocalMediaFile(uri, mime).catch(() => {});
                        }
                      },
                    })}
                    {renderOptionRow({
                      key: 'remove-partial',
                      icon: 'trash-outline',
                      title: isAr ? 'حذف من الهاتف' : 'Remove from Device',
                      subtitle: isAr ? 'تفريغ مساحة التخزين' : 'Delete downloaded file',
                      tint: dangerColor,
                      showDivider: false,
                      onPress: () => {
                        onClose();
                        onSelectRemove('all');
                      },
                    })}
                  </View>
                ) : (
                  /* Fully Downloaded -> Export to Photos/Files or Clean Choose Which Part to Keep */
                  <View>
                    {downloadedTrack?.videoLocalUri && renderOptionRow({
                      key: 'full-export-photos',
                      icon: 'images-outline',
                      title: isAr ? 'حفظ الفيديو في معرض الصور' : 'Save Video to iPhone Photos',
                      subtitle: isAr ? 'نسخ الملف إلى ألبوم الكاميرا' : 'Export directly to Camera Roll',
                      tint: blueSky,
                      onPress: () => {
                        const target = downloadedTrack;
                        onClose();
                        downloadService
                          .exportDownloadedVideoToPhotos(target)
                          .then(() => {
                            ToastManager.show({
                              title: isAr ? 'تم الحفظ في معرض الصور' : 'Saved to iPhone Photos',
                              subtitle: target.title,
                              icon: 'images-outline',
                              duration: 2400,
                            });
                          })
                          .catch((err) => {
                            ToastManager.show({
                              title: isAr ? 'تعذر الحفظ في الصور' : 'Could Not Save to Photos',
                              subtitle: String(err?.message || ''),
                              icon: 'alert-circle-outline',
                              duration: 2800,
                            });
                          });
                      },
                    })}
                    {downloadedTrack && renderOptionRow({
                      key: 'full-save-files',
                      icon: 'folder-outline',
                      title: isAr ? 'حفظ في الملفات / مشاركة' : 'Save to Files / Share',
                      subtitle: isAr ? 'حفظ في تطبيق الملفات أو iCloud أو المشاركة' : 'Export to iPhone Files, iCloud, or Share',
                      onPress: () => {
                        const uri = downloadedTrack.videoLocalUri || downloadedTrack.audioLocalUri;
                        const mime = downloadedTrack.videoLocalUri ? 'video/mp4' : 'audio/mp4';
                        onClose();
                        if (uri) {
                          shareLocalMediaFile(uri, mime).catch(() => {});
                        }
                      },
                    })}
                    {renderOptionRow({
                      key: 'remove-video-only',
                      icon: 'musical-notes-outline',
                      title: isAr ? 'الإبقاء على الموسيقى فقط' : 'Keep Music Only',
                      subtitle: isAr ? 'حذف الفيديو لتوفير المساحة' : 'Remove video file only',
                      onPress: () => {
                        onClose();
                        onSelectRemove('video');
                      },
                    })}
                    {renderOptionRow({
                      key: 'remove-audio-only',
                      icon: 'videocam-outline',
                      title: isAr ? 'الإبقاء على الفيديو فقط' : 'Keep Video Only',
                      subtitle: isAr ? 'حذف مسار الصوت المنفصل' : 'Remove standalone audio',
                      onPress: () => {
                        onClose();
                        onSelectRemove('audio');
                      },
                    })}
                    {renderOptionRow({
                      key: 'remove-all',
                      icon: 'trash-outline',
                      title: isAr ? 'حذف الكل من الهاتف' : 'Remove Entire Download',
                      subtitle: isAr ? 'حذف الموسيقى والفيديو معاً' : 'Delete both music and video',
                      tint: dangerColor,
                      showDivider: false,
                      onPress: () => {
                        onClose();
                        onSelectRemove('all');
                      },
                    })}
                  </View>
                )}
              </View>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    );
  }
);

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.42)',
    justifyContent: 'flex-end',
    paddingHorizontal: 14,
  },
  sheetWrap: {
    width: '100%',
    alignSelf: 'center',
  },
  glassShell: {
    borderRadius: 30,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 14 },
        shadowOpacity: 0.3,
        shadowRadius: 24,
      },
      android: { elevation: 16 },
    }),
  },
  innerContent: {
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 10,
  },
  headerRow: {
    alignItems: 'center',
    gap: 12,
    paddingBottom: 14,
  },
  coverBox: {
    width: 48,
    height: 48,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    backgroundColor: 'rgba(128, 128, 128, 0.14)',
  },
  coverImg: {
    width: '100%',
    height: '100%',
  },
  coverFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerMeta: {
    flex: 1,
    gap: 2,
  },
  trackTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  trackArtist: {
    fontSize: 13,
    fontWeight: '400',
  },
  statusMeta: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 1,
  },
  closeBtn: {
    padding: 6,
  },
  headerDivider: {
    height: StyleSheet.hairlineWidth,
    marginBottom: 4,
  },
  menuRow: {
    minHeight: 54,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 14,
  },
  menuIcon: {
    width: 24,
    textAlign: 'center',
  },
  menuBody: {
    flex: 1,
    gap: 2,
  },
  menuTitle: {
    fontSize: 15.5,
    fontWeight: '600',
    letterSpacing: -0.15,
  },
  menuSub: {
    fontSize: 12.5,
    fontWeight: '400',
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 2,
  },
});

export default DownloadOptionsModal;
