import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ToastManager } from '../../../components/InAppToast';
import {
  downloadService,
  type DownloadedTrack,
} from '../../../services/downloadService';
import { useAudioStore } from '../../../store/useAudioStore';
import { shareLocalMediaFile } from '../core/mediaExportService';
import { getPlatformMeta } from '../core/platformMetadata';
import { inferSourcePlatform } from '../core/sourceMetadataStore';

export interface DownloadedVideoPlayerModalProps {
  item: DownloadedTrack | null;
  isAr: boolean;
  onClose: () => void;
}

const InnerVideoPlayerSurface: React.FC<{
  item: DownloadedTrack;
  isAr: boolean;
  onClose: () => void;
}> = ({ item, isAr, onClose }) => {
  const insets = useSafeAreaInsets();
  const [savingToPhotos, setSavingToPhotos] = useState(false);

  const videoUri = item.videoLocalUri || '';
  const player = useVideoPlayer(videoUri, (p) => {
    p.loop = false;
    p.play();
  });

  // Pause background music automatically so video audio doesn't overlap
  useEffect(() => {
    const audioState = useAudioStore.getState();
    if (audioState.isPlaying) {
      audioState.togglePlay().catch(() => {});
    }
  }, []);

  const platformMeta = getPlatformMeta(item.sourcePlatform || inferSourcePlatform(item));
  const rowDirection = isAr ? 'row-reverse' : 'row';
  const textAlign = isAr ? 'right' : 'left';
  const writingDirection = isAr ? 'rtl' : 'ltr';

  const handleSaveToPhotos = async () => {
    if (savingToPhotos) return;
    setSavingToPhotos(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await downloadService.exportDownloadedVideoToPhotos(item);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      ToastManager.show({
        title: isAr ? 'تم الحفظ في معرض الصور' : 'Saved to iPhone Photos',
        subtitle: item.title,
        icon: 'images-outline',
        duration: 2400,
      });
    } catch (err: any) {
      ToastManager.show({
        title: isAr ? 'تعذر الحفظ في الصور' : 'Could Not Save to Photos',
        subtitle: String(err?.message || ''),
        icon: 'alert-circle-outline',
        duration: 2800,
      });
    } finally {
      setSavingToPhotos(false);
    }
  };

  const handleShare = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      await shareLocalMediaFile(videoUri, 'video/mp4');
    } catch {
      // Ignore user cancel
    }
  };

  return (
    <View style={styles.root}>
      <VideoView
        player={player}
        style={styles.videoCanvas}
        nativeControls
        contentFit="contain"
        allowsPictureInPicture
      />

      {/* Top Translucent HUD */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: Math.max(insets.top, 14) + 6,
            flexDirection: rowDirection,
          },
        ]}
      >
        <TouchableOpacity
          activeOpacity={0.78}
          onPress={onClose}
          style={styles.hudCircleBtn}
          accessibilityLabel={isAr ? 'إغلاق' : 'Close'}
        >
          <Ionicons name="close" size={22} color="#FFFFFF" />
        </TouchableOpacity>

        <View style={styles.hudMetaCol}>
          <Text
            style={[styles.hudTitle, { textAlign, writingDirection }]}
            numberOfLines={1}
          >
            {item.title}
          </Text>
          <Text
            style={[styles.hudSub, { textAlign, writingDirection }]}
            numberOfLines={1}
          >
            {[
              isAr ? platformMeta?.nameAr : platformMeta?.name,
              item.videoQualityLabel,
              item.fileSizeMB,
            ]
              .filter(Boolean)
              .join(' • ')}
          </Text>
        </View>

        <TouchableOpacity
          activeOpacity={0.78}
          onPress={handleSaveToPhotos}
          disabled={savingToPhotos}
          style={styles.hudCircleBtn}
          accessibilityLabel={isAr ? 'حفظ في الصور' : 'Save to Photos'}
        >
          {savingToPhotos ? (
            <ActivityIndicator size="small" color="#FFFFFF" />
          ) : (
            <Ionicons name="images-outline" size={19} color="#FFFFFF" />
          )}
        </TouchableOpacity>

        <TouchableOpacity
          activeOpacity={0.78}
          onPress={handleShare}
          style={styles.hudCircleBtn}
          accessibilityLabel={isAr ? 'مشاركة' : 'Share'}
        >
          <Ionicons name="share-outline" size={20} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
    </View>
  );
};

/**
 * Isolated Fullscreen Offline Video Player for the Downloaded -> Videos tab.
 * Plays TikTok, X, Pinterest, and YouTube videos directly without touching the Music queue.
 */
export const DownloadedVideoPlayerModal: React.FC<DownloadedVideoPlayerModalProps> = React.memo(
  ({ item, isAr, onClose }) => {
    if (!item || !item.videoLocalUri) return null;

    return (
      <Modal
        visible
        animationType="slide"
        presentationStyle="fullScreen"
        supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        onRequestClose={onClose}
      >
        <InnerVideoPlayerSurface item={item} isAr={isAr} onClose={onClose} />
      </Modal>
    );
  }
);

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000000',
  },
  videoCanvas: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 16,
    paddingBottom: 14,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    alignItems: 'center',
    gap: 10,
  },
  hudCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hudMetaCol: {
    flex: 1,
    gap: 2,
  },
  hudTitle: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  hudSub: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 12,
    fontWeight: '500',
  },
});
