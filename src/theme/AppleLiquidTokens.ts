// src/theme/AppleLiquidTokens.ts

export const APPLE_BAR_METRICS = {
  /** الارتفاع القياسي للشريط العائم في iOS */
  barHeight: 62,
  /** الهوامش الجانبية لإعطاء إحساس الجزيرة الزجاجية العائمة */
  horizontalMargin: 24,
  /** المسافة من أسفل الشاشة (فوق شريط مؤشر الصفحة الرئيسية) */
  bottomOffset: 22,
  /** الفراغ الموحد الدقيق بين حدود الشريط والفقاعة الزجاجية */
  innerInset: 3,
  /** ارتفاع الفقاعة المحسوب بدقة هندسية */
  bubbleHeight: 56, // barHeight - (innerInset * 2)
  iconSize: 22,
  labelSize: 11,
};

export const APPLE_HEADER_METRICS = {
  horizontalPadding: 18,
  topPaddingExtra: 6,
  bottomPadding: 10,
  titleSize: 32,
  avatarSize: 36,
};

export const APPLE_LIQUID_COLORS = {
  dark: {
    /** شريط زجاجي سبجي عميق بنفاذية ضوئية متدرجة */
    barBg: 'rgba(14, 14, 18, 0.78)',
    barBorder: 'rgba(255, 255, 255, 0.10)',
    barBorderTop: 'rgba(255, 255, 255, 0.18)',

    /** 🔮 كبسولة Apple Liquid Glass الأصلية (مات بلورية صافية بدون تدرج بلاستيكي) */
    bubbleBg: 'rgba(255, 255, 255, 0.12)',
    bubbleBorder: 'rgba(255, 255, 255, 0.18)',

    /** سطح البطاقات والأزرار الزجاجية الموحدة */
    glassSurface: 'rgba(18, 22, 30, 0.48)',
    glassBorder: 'rgba(255, 255, 255, 0.14)',
    glassSpecularTop: 'rgba(255, 255, 255, 0.34)',

    activeTint: '#FFFFFF',
    inactiveTint: 'rgba(255, 255, 255, 0.42)',
  },
  light: {
    barBg: 'rgba(246, 246, 248, 0.85)',
    barBorder: 'rgba(0, 0, 0, 0.06)',
    barBorderTop: 'rgba(255, 255, 255, 0.90)',

    bubbleBg: '#FFFFFF',
    bubbleBorder: 'rgba(0, 0, 0, 0.06)',

    glassSurface: 'rgba(255, 255, 255, 0.68)',
    glassBorder: 'rgba(15, 23, 42, 0.08)',
    glassSpecularTop: 'rgba(255, 255, 255, 0.95)',

    activeTint: '#000000',
    inactiveTint: 'rgba(60, 60, 67, 0.50)',
  },
};
