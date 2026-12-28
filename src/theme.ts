/*
 * المظهر — نفس هوية دوايا الرئيسي «رملي دافي» (2026-12-28).
 * الافتراضي فاتح ويفضل فاتح لحد ما المستخدم يغيّره بنفسه من
 * الحساب والإعدادات: فاتح / داكن / حسب الجهاز. «حسب الجهاز»
 * ما بيشتغلش غير لو المستخدم اختاره صراحة.
 */
export type AppearancePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const APPEARANCE_STORAGE_KEY = 'dawaya-pharmacy-appearance';
export const APPEARANCE_OPTIONS: { value: AppearancePreference; label: string }[] = [
  { value: 'light', label: 'فاتح' },
  { value: 'dark', label: 'داكن' },
  { value: 'system', label: 'حسب الجهاز' },
];

export function normalizeAppearance(value: unknown): AppearancePreference {
  return value === 'dark' || value === 'system' ? value : 'light';
}

export function resolveTheme(preference: AppearancePreference, systemDark: boolean): ResolvedTheme {
  if (preference === 'system') return systemDark ? 'dark' : 'light';
  return preference;
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function readAppearance(): AppearancePreference {
  try {
    return normalizeAppearance(window.localStorage.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return 'light';
  }
}

export function applyAppearance(preference: AppearancePreference): ResolvedTheme {
  const resolved = resolveTheme(preference, systemPrefersDark());
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.appearance = preference;
  root.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#1D120C' : '#FBF3E9');
  return resolved;
}

export function setAppearance(preference: AppearancePreference): ResolvedTheme {
  try {
    window.localStorage.setItem(APPEARANCE_STORAGE_KEY, preference);
  } catch { /* المظهر يطبق على الجلسة دي حتى لو التخزين مقفول */ }
  return applyAppearance(preference);
}

/* يطبق اختيار المستخدم المحفوظ (أو الفاتح الافتراضي) ويفضل متابع
 * تغيير وضع الجهاز بس لو الاختيار «حسب الجهاز» صراحة. */
export function initAppearance(): void {
  applyAppearance(readAppearance());
  try {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (readAppearance() === 'system') applyAppearance('system');
    };
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
    else if (typeof (media as any).addListener === 'function') (media as any).addListener(onChange);
  } catch { /* من غير متابعة جهاز، الاختيار الصريح شغال عادي */ }
  try {
    window.addEventListener('storage', (event) => {
      if (event.key === APPEARANCE_STORAGE_KEY) applyAppearance(readAppearance());
    });
  } catch { /* تجاهل */ }
}
