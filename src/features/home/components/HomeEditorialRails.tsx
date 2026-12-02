import React, { memo } from 'react';
import type {
  HomeDashboardFeed,
  HomeMixCollection,
} from '../../../services/recommendation';
import type { ArtistAlbumItem } from '../../../services/youtubeMusicService';
import { HomeMixesRail } from './HomeMixesRail';
import { HomeCollectionsRail } from './HomeCollectionsRail';

interface HomeEditorialRailsProps {
  feed: HomeDashboardFeed;
  isAr: boolean;
  onOpenMix: (mix: HomeMixCollection) => void;
  onPlayMix: (mix: HomeMixCollection) => void;
  onOpenCollection: (item: ArtistAlbumItem) => void;
  onOpenAlbumsWindow?: () => void;
}

/**
 * Isolated memoized container for Home editorial rails.
 * Strictly keeps Home focused on Made For You & Albums For You
 * (Artists, New Releases, Music Videos & Playlists belong in Music Screen).
 */
export const HomeEditorialRails: React.FC<HomeEditorialRailsProps> = memo(
  ({
    feed,
    isAr,
    onOpenMix,
    onPlayMix,
    onOpenCollection,
    onOpenAlbumsWindow,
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
        items={feed.albums}
        isAr={isAr}
        onPressItem={onOpenCollection}
        onTitlePress={onOpenAlbumsWindow}
      />
    </>
  )
);
