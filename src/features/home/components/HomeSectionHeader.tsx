import React, { memo } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../theme/ThemeContext';

interface HomeSectionHeaderProps {
  title: string;
  subtitle?: string;
  isAr?: boolean;
  actionLabel?: string;
  onActionPress?: () => void;
  onTitlePress?: () => void;
  showTitleChevron?: boolean;
}

export const HomeSectionHeader: React.FC<HomeSectionHeaderProps> = memo(
  ({
    title,
    subtitle,
    isAr = false,
    actionLabel,
    onActionPress,
    onTitlePress,
    showTitleChevron = false,
  }) => {
    const { theme } = useTheme();
    const rowDirection = isAr ? 'row-reverse' : 'row';
    const textAlign = isAr ? 'right' : 'left';
    const writingDirection = isAr ? 'rtl' : 'ltr';

    return (
      <View style={[styles.wrap, { flexDirection: rowDirection }]}>
        <View style={{ flex: 1, alignItems: isAr ? 'flex-end' : 'flex-start' }}>
          {onTitlePress ? (
            <TouchableOpacity
              onPress={onTitlePress}
              activeOpacity={0.68}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 12 }}
              style={[styles.titleBtn, { flexDirection: rowDirection }]}
            >
              <Text
                style={[
                  styles.title,
                  { color: theme.textPrimary, textAlign, writingDirection },
                ]}
                numberOfLines={1}
              >
                {title}
              </Text>
              {showTitleChevron ? (
                <Ionicons
                  name={isAr ? 'chevron-back' : 'chevron-forward'}
                  size={17}
                  color={theme.textSecondary}
                  style={{ marginTop: 1 }}
                />
              ) : null}
            </TouchableOpacity>
          ) : (
            <Text
              style={[
                styles.title,
                { color: theme.textPrimary, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {title}
            </Text>
          )}
          {subtitle ? (
            <Text
              style={[
                styles.subtitle,
                { color: theme.textSecondary, textAlign, writingDirection },
              ]}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>

        {onActionPress ? (
          <TouchableOpacity
            onPress={onActionPress}
            activeOpacity={0.75}
            style={[styles.actionBtn, { flexDirection: rowDirection }]}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            {actionLabel ? (
              <Text style={[styles.actionText, { color: theme.textPrimary }]}>
                {actionLabel}
              </Text>
            ) : null}
            <Ionicons
              name={isAr ? 'chevron-back' : 'chevron-forward'}
              size={16}
              color={theme.textSecondary}
            />
          </TouchableOpacity>
        ) : null}
      </View>
    );
  }
);

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: 16,
    marginBottom: 10,
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleBtn: {
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
  },
  title: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  subtitle: {
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 2,
  },
  actionBtn: {
    alignItems: 'center',
    gap: 3,
    paddingVertical: 4,
  },
  actionText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
