import { STEPS, WEEK, crossesMidnight, dayName, hourLabel, momentsText, stepLabel, timingPreview, timingToCron, type Timing } from "./timing";

const MODES = [["daily", "Every day"], ["days", "Selected days"], ["cron", "Cron"]] as const;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/** When the task runs, with what that comes to: runs a day and the next ones. */
export function TimingFields({ timing, error, onChange }: { timing: Timing; error?: string | undefined; onChange: (timing: Timing) => void }) {
  const set = (change: Partial<Timing>) => onChange({ ...timing, ...change });
  const when = timingToCron(timing);
  const preview = "cron" in when ? timingPreview(when.cron, new Date()) : undefined;
  return (
    <fieldset className="field schedules-when">
      <legend className="field-label">When</legend>
      <div className="segmented" role="group" aria-label="Days">
        {MODES.map(([mode, label]) => (
          <button key={mode} type="button" aria-pressed={timing.mode === mode}
            // Cron opens with what the other fields say now.
            onClick={() => set({ mode, ...(mode === "cron" && "cron" in when ? { cron: when.cron } : {}) })}>{label}</button>
        ))}
      </div>
      {timing.mode === "cron" ? (
        <input type="text" aria-label="Cron expression" className="schedules-cron" value={timing.cron} spellCheck={false} placeholder="*/10 9-20 * * 1-5" onChange={(e) => set({ cron: e.target.value })} />
      ) : (
        <>
          {timing.mode === "days" ? (
            <div className="segmented" role="group" aria-label="Days of the week">
              {WEEK.map((day) => (
                <button key={day} type="button" aria-pressed={timing.days.includes(day)}
                  onClick={() => set({ days: timing.days.includes(day) ? timing.days.filter((d) => d !== day) : [...timing.days, day] })}>{dayName(day)}</button>
              ))}
            </div>
          ) : null}
          <div className="segmented" role="group" aria-label="Runs in a day">
            {([[false, "Once a day"], [true, "Several times"]] as const).map(([repeat, label]) => (
              <button key={label} type="button" aria-pressed={timing.repeat === repeat} onClick={() => set({ repeat })}>{label}</button>
            ))}
          </div>
          {timing.repeat ? (
            <div className="schedules-window">
              <label>every <select className="select-compact" value={timing.every} onChange={(e) => set({ every: Number(e.target.value) })}>
                {STEPS.map((step) => <option key={step} value={step}>{stepLabel(step)}</option>)}
              </select></label>
              <label>from <select className="select-compact" value={timing.from} onChange={(e) => set({ from: Number(e.target.value) })}>
                {HOURS.map((hour) => <option key={hour} value={hour}>{hourLabel(hour)}</option>)}
              </select></label>
              <label>to <select className="select-compact" value={timing.to} onChange={(e) => set({ to: Number(e.target.value) })}>
                {HOURS.map((hour) => <option key={hour} value={hour + 1}>{hourLabel(hour + 1)}</option>)}
              </select></label>
            </div>
          ) : (
            <div className="schedules-window"><label>at <input type="time" className="text-input" value={timing.time} onChange={(e) => set({ time: e.target.value })} /></label></div>
          )}
        </>
      )}
      {preview && preview.next.length > 0 ? (
        <span className="field-hint" role="status">
          {preview.perDay > 1 ? `${preview.perDay} runs a day. ` : ""}Next: {momentsText(preview.next)}
        </span>
      ) : null}
      {crossesMidnight(timing) ? <span className="field-hint">The hours after midnight count as the next day: they run only when that day is selected too.</span> : null}
      {error ?? ("problem" in when && timing.mode === "cron") ? <span className="field-error" role="alert">{error ?? ("problem" in when ? when.problem : "")}</span> : null}
    </fieldset>
  );
}
