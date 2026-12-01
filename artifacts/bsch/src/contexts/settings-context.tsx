import { createContext, useContext, useState, useEffect, useCallback, ReactNode } from "react";
import { apiGet } from "@/lib/api";

export interface IncidentSignatory {
  title: string;
  name: string;
}

/** The three signatories that used to be hard-coded in the incident report. */
export const DEFAULT_INCIDENT_SIGNATORIES: IncidentSignatory[] = [
  { title: "مدير إدارة الرعاية الحرجة و العاجلة", name: "د / أحمد حراز" },
  { title: "مدير عام الطب العلاجي", name: "د / سعيد عوض" },
  { title: "وكيل الوزارة", name: "أ.د / إسلام عساف" },
];

/**
 * Parse the stored `incident_signatories` setting (JSON array of
 * {title, name}). Unset/invalid → the defaults above. An explicitly stored
 * empty array `[]` → no signatories (the report renders without signatures).
 */
export function parseIncidentSignatories(raw: string | null | undefined): IncidentSignatory[] {
  if (!raw) return [...DEFAULT_INCIDENT_SIGNATORIES];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [...DEFAULT_INCIDENT_SIGNATORIES];
    return list
      .filter((s): s is IncidentSignatory => !!s && typeof (s as IncidentSignatory).title === "string" && typeof (s as IncidentSignatory).name === "string")
      .map(s => ({ title: s.title.trim(), name: s.name.trim() }))
      .filter(s => s.title || s.name);
  } catch {
    return [...DEFAULT_INCIDENT_SIGNATORIES];
  }
}

interface AppSettings {
  hospital_name: string;
  logo_base64: string | null;
  supervisors: string;
  incident_signatories: string;
  watermark_enabled: boolean;
}

const DEFAULT_SETTINGS: AppSettings = {
  hospital_name: "مستشفى الأطفال التخصصي بالبحيرة",
  logo_base64: null,
  supervisors: "",
  incident_signatories: "",
  watermark_enabled: true,
};

const SettingsContext = createContext<{
  settings: AppSettings;
  refreshSettings: () => Promise<void>;
}>({
  settings: DEFAULT_SETTINGS,
  refreshSettings: async () => {},
});

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(() => {
    try {
      const cached = localStorage.getItem("bsch_settings");
      if (cached) return { ...DEFAULT_SETTINGS, ...JSON.parse(cached) };
    } catch {}
    return DEFAULT_SETTINGS;
  });

  const refreshSettings = useCallback(async () => {
    try {
      const data = await apiGet<Record<string, string>>(`/api/settings?_=${Date.now()}`);
      const next: AppSettings = {
        hospital_name: data.hospital_name || DEFAULT_SETTINGS.hospital_name,
        logo_base64: data.logo_base64 || null,
        supervisors: data.supervisors || "",
        incident_signatories: data.incident_signatories || "",
        watermark_enabled: data.watermark_enabled !== "false",
      };
      setSettings(next);
      localStorage.setItem("bsch_settings", JSON.stringify(next));
    } catch {}
  }, []);

  useEffect(() => {
    refreshSettings();
  }, [refreshSettings]);

  return (
    <SettingsContext.Provider value={{ settings, refreshSettings }}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useAppSettings() {
  const { settings } = useContext(SettingsContext);
  return settings;
}

export function useSettingsActions() {
  const { refreshSettings } = useContext(SettingsContext);
  return { refreshSettings };
}
