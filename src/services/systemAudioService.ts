import React from 'react';
import { Platform, ViewProps } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { requireNativeView } from 'expo';

export type AudioRouteKind = 'speaker' | 'bluetooth' | 'airplay' | 'headphones' | 'car';

export interface AudioRouteInfo {
  portName: string;
  portType: string;
  kind: AudioRouteKind;
}

interface A7SystemAudioNativeModule {
  getSystemVolume: () => Promise<number>;
  setSystemVolume: (level: number) => Promise<void>;
  getCurrentAudioRoute: () => Promise<AudioRouteInfo>;
  presentRoutePicker: () => Promise<void>;
  activateBackgroundAudioSession?: (mixWithOthers: boolean) => Promise<void>;
  startNativeSilentAnchor?: () => Promise<void>;
  stopNativeSilentAnchor?: () => Promise<void>;
  addListener?: (eventName: string, listener: (payload: any) => void) => { remove: () => void };
}

let cachedNativeModule: A7SystemAudioNativeModule | null | undefined;
let cachedNativePickerView: React.ComponentType<ViewProps & { prioritizesVideoDevices?: boolean }> | null | undefined;

export function getNativeSystemAudioModule(): A7SystemAudioNativeModule | null {
  if (Platform.OS !== 'ios') return null;
  if (cachedNativeModule !== undefined) return cachedNativeModule;
  try {
    cachedNativeModule = requireOptionalNativeModule<A7SystemAudioNativeModule>('A7SystemAudio');
  } catch {
    cachedNativeModule = null;
  }
  return cachedNativeModule ?? null;
}

export function isNativeSystemAudioAvailable(): boolean {
  return Boolean(getNativeSystemAudioModule());
}

export function getNativeRoutePickerView(): React.ComponentType<
  ViewProps & { prioritizesVideoDevices?: boolean }
> | null {
  if (!isNativeSystemAudioAvailable()) return null;
  if (cachedNativePickerView !== undefined) return cachedNativePickerView;
  try {
    cachedNativePickerView = requireNativeView('A7SystemAudio', 'A7RoutePickerView');
  } catch {
    cachedNativePickerView = null;
  }
  return cachedNativePickerView ?? null;
}

export async function getSystemVolumeAsync(): Promise<number | null> {
  const mod = getNativeSystemAudioModule();
  if (!mod) return null;
  try {
    const vol = await mod.getSystemVolume();
    return typeof vol === 'number' && !Number.isNaN(vol) ? Math.max(0, Math.min(1, vol)) : null;
  } catch {
    return null;
  }
}

export async function setSystemVolumeAsync(level: number): Promise<boolean> {
  const mod = getNativeSystemAudioModule();
  if (!mod) return false;
  try {
    await mod.setSystemVolume(Math.max(0, Math.min(1, level)));
    return true;
  } catch {
    return false;
  }
}

export async function getCurrentAudioRouteAsync(): Promise<AudioRouteInfo> {
  const fallback: AudioRouteInfo = {
    portName: 'iPhone Speaker',
    portType: 'Speaker',
    kind: 'speaker',
  };
  const mod = getNativeSystemAudioModule();
  if (!mod) return fallback;
  try {
    const route = await mod.getCurrentAudioRoute();
    if (route && route.portName) {
      return route;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export async function presentNativeRoutePickerAsync(): Promise<boolean> {
  const mod = getNativeSystemAudioModule();
  if (!mod) return false;
  try {
    await mod.presentRoutePicker();
    return true;
  } catch {
    return false;
  }
}

export async function activateNativeBackgroundAudioSessionAsync(
  mixWithOthers: boolean
): Promise<boolean> {
  const mod = getNativeSystemAudioModule();
  if (!mod?.activateBackgroundAudioSession) return false;
  try {
    await mod.activateBackgroundAudioSession(mixWithOthers);
    return true;
  } catch {
    return false;
  }
}

export async function startNativeSilentAnchorAsync(): Promise<boolean> {
  const mod = getNativeSystemAudioModule();
  if (!mod?.startNativeSilentAnchor) return false;
  try {
    await mod.startNativeSilentAnchor();
    return true;
  } catch {
    return false;
  }
}

export async function stopNativeSilentAnchorAsync(): Promise<boolean> {
  const mod = getNativeSystemAudioModule();
  if (!mod?.stopNativeSilentAnchor) return false;
  try {
    await mod.stopNativeSilentAnchor();
    return true;
  } catch {
    return false;
  }
}

export function subscribeSystemVolume(
  listener: (volume: number) => void
): () => void {
  const mod = getNativeSystemAudioModule();
  if (!mod || typeof mod.addListener !== 'function') {
    return () => {};
  }
  try {
    const sub = mod.addListener('onVolumeChange', (payload: any) => {
      const vol = payload?.volume;
      if (typeof vol === 'number' && !Number.isNaN(vol)) {
        listener(Math.max(0, Math.min(1, vol)));
      }
    });
    return () => sub?.remove?.();
  } catch {
    return () => {};
  }
}

export function subscribeAudioRouteChange(
  listener: (route: AudioRouteInfo) => void
): () => void {
  const mod = getNativeSystemAudioModule();
  if (!mod || typeof mod.addListener !== 'function') {
    return () => {};
  }
  try {
    const sub = mod.addListener('onRouteChange', (payload: any) => {
      if (payload?.portName) {
        listener(payload as AudioRouteInfo);
      }
    });
    return () => sub?.remove?.();
  } catch {
    return () => {};
  }
}
