import { PREVIEW_SECONDS, SettingKey } from "../app/settings.mjs";
import { THEME_OPTIONS, settingsNoticeText } from "./panel-settings.mjs";
import type { SettingsPatch, SettingsState } from "./types";

interface Props {
  settings: SettingsState;
  onChange(patch: SettingsPatch): void;
}

/** Theme choice. Main sets it for both windows; the page only follows the system scheme. */
function ThemeChoice({ settings, onChange }: Props) {
  return (
    <fieldset className="settings-group settings-choice">
      <legend>Theme</legend>
      <div className="choice-row" role="radiogroup" aria-label="Theme">
        {THEME_OPTIONS.map((option) => (
          <label key={option.value} className="choice">
            <input
              type="radio"
              name={SettingKey.THEME}
              value={option.value}
              checked={settings.theme === option.value}
              onChange={() => onChange({ theme: option.value })}
            />
            {option.label}
          </label>
        ))}
      </div>
      <p className="muted">System follows Windows, and changes with it.</p>
    </fieldset>
  );
}

/** Reply previews beside Dinosaurio: on or off, and how long one stays. */
function PreviewChoice({ settings, onChange }: Props) {
  return (
    <section className="settings-group" aria-label="Desktop previews">
      <h3>Desktop</h3>
      <label className="preview-toggle">
        <input
          type="checkbox"
          checked={settings.desktopPreviews}
          onChange={(event) => onChange({ desktopPreviews: event.target.checked })}
        />
        Show temporary reply previews
      </label>
      <label className="preview-duration">
        Each preview stays for
        <select
          value={settings.previewSeconds}
          disabled={!settings.desktopPreviews}
          onChange={(event) => onChange({ previewSeconds: Number(event.target.value) })}
        >
          {PREVIEW_SECONDS.map((seconds) => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
        </select>
      </label>
      <p className="muted">A preview going away, or previews being off, does not mark a reply as read.</p>
    </section>
  );
}

/** The person's preferences. Every control here changes something real, and is saved. */
export function SettingsPreferences(props: Props) {
  const notice = settingsNoticeText(props.settings.notice);
  return (
    <>
      {notice && <p className="settings-notice" role="status">{notice}</p>}
      <ThemeChoice {...props} />
      <PreviewChoice {...props} />
    </>
  );
}
