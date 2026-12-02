import React, { memo } from 'react';
import type { Track } from '../../../store/useAudioStore';
import type {
  HomeArtistRecommendation,
  HomeDashboardFeed,
  HomeMixCollection,
} from '../../../services/recommendation';
import type { ArtistAlbumItem } from '../../../services/youtubeMusicService';
import { HomeMixesRail } from './HomeMixesRail';
import { HomeCollectionsRail } from './HomeCollectionsRail';
import { HomeArtistsRail } from './HomeArtistsRail';
import { HomeVideosRail } from './HomeVideosRail';

interface HomeEditorialRailsProps {
  feed: HomeDashboardFeed;
  isAr: boolean;
  onOpenMix: (mix: HomeMixCollection) => void;
  onPlayMix: (mix: HomeMixCollection) => void;
  onOpenCollection: (item: ArtistAlbumItem) => void;
  onOpenArtist: (artist: HomeArtistRecommendation) => void;
  onPlayVideo: (track: Track, list: Track[], index: number) => void;
}

/**
 * Isolated memoized container for Made For You & editorial Home rails.
 * Zero re-renders during Hero card swipes or Quick Picks background updates.
 */
export const HomeEditorialRails: React.FC<HomeEditorialRailsProps> = memo(
  ({
    feed,
    isAr,
    onOpenMix,
    onPlayMix,
    onOpenCollection,
    onOpenArtist,
    onPlayVideo,
  }) => (
    <>
      <HomeMixesRail
        mixes={feed.forYouMixes}
        isAr={isAr}
        onOpenMix={onOpenMix}
        onPlayMix={onPlayMix}
      />

      <HomeCollectionsRail
        title={isAr ? 'ألبومات مقترحة لك' : 'Albums For You'}
        subtitle={
          isAr
            ? 'ألبومات تتكيّف باستمرار مع استماعك'
            : 'Live albums tailored to your listening DNA'
        }
        items={feed.albums}
        isAr={isAr}
        onPressItem={onOpenCollection}
      />

      <HomeArtistsRail
        artists={feed.artists}
        isAr={isAr}
        onPressArtist={onOpenArtist}
      />

      <HomeCollectionsRail
        title={isAr ? 'إصدارات جديدة' : 'New Releases'}
        subtitle={
          isAr
            ? 'أحدث الألبومات والمقاطع القريبة من ذوقك'
            : 'Fresh drops inspired by your horizon'
        }
        items={feed.newReleases}
        isAr={isAr}
        highlightBadge={isAr ? 'جديد' : 'NEW'}
        accentColor="#34D399"
        onPressItem={onOpenCollection}
      />

      <HomeVideosRail
        videos={feed.musicVideos}
        isAr={isAr}
        onPlayVideo={onPlayVideo}
      />

      <HomeCollectionsRail
        title={isAr ? 'قوائم تشغيل وميكسات' : 'Playlists & Radio'}
        subtitle={
          isAr
            ? 'قوائم متجددة ومحطاتك المربوطة'
            : 'Evolving mixes and connected playlists'
        }
        items={feed.playlists}
        isAr={isAr}
        highlightBadge="MIX"
        accentColor="#A78BFA"
        onPressItem={onOpenCollection}
      />
    </>
  )
);
