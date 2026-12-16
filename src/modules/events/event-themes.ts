export const EVENT_THEME_IDS = [
  "superhero",
  "princess",
  "jungle_safari",
  "space_adventure",
] as const;

export const EVENT_THEMES = [
  { id: EVENT_THEME_IDS[0], label: "Superhero" },
  { id: EVENT_THEME_IDS[1], label: "Princess" },
  { id: EVENT_THEME_IDS[2], label: "Jungle Safari" },
  { id: EVENT_THEME_IDS[3], label: "Space Adventure" },
] as const;

const themeLabels = new Map<string, string>(EVENT_THEMES.map(({ id, label }) => [id, label]));

export function getEventThemeLabel(themeId: string): string {
  return themeLabels.get(themeId) ?? themeId.replaceAll("_", " ");
}
