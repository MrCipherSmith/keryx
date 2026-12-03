// One publisher per webview. Registration fences reports from previous projects.
// Work changes must reach native quit/close handlers even while a menu update waits.
import type { ActiveProjectSession, ProjectExitWork } from "./projects";
import type { ProjectActivity } from "../shell/projectRail";

type Send = (command: string, payload: Record<string, unknown>) => Promise<void>;
type Payload = Record<string, unknown>;

interface Report {
  key: string;
  payload: Payload;
  done: Promise<void>;
  resolve: () => void;
  reject: (reason: unknown) => void;
  sent: boolean;
}

class Reports {
  private current?: Report;
  latest?: Payload;
  private revision = 0;
  private ready = false;
  private sending = false;

  constructor(
    private readonly send: (payload: Payload, revision: number) => Promise<void>,
    private readonly oneAtATime: boolean,
  ) {}

  put(payload: Payload): Promise<void> {
    const key = JSON.stringify(payload);
    if (this.current?.key === key) return this.current.done;
    if (this.current && !this.current.sent) this.current.resolve();
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const done = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    this.latest = payload;
    this.current = { key, payload, done, resolve, reject, sent: false };
    this.flush();
    return done;
  }

  enable() { this.ready = true; this.flush(); }

  stop() {
    this.ready = false;
    if (this.current && !this.current.sent) this.current.resolve();
  }

  registrationFailed(error: unknown) {
    this.ready = false;
    if (this.current && !this.current.sent) this.current.reject(error);
  }

  private flush() {
    const report = this.current;
    if (!this.ready || !report || report.sent || (this.oneAtATime && this.sending)) return;
    report.sent = true;
    this.sending = true;
    void this.send(report.payload, ++this.revision).then(() => {
      report.resolve();
    }, error => {
      if (this.current === report) this.current = undefined;
      report.reject(error);
    }).finally(() => { this.sending = false; this.flush(); });
  }
}

export class ProjectActivityDelivery {
  private registrations: Promise<void> = Promise.resolve();
  private view?: { cwd: string | null; work: Reports; menu: Reports; failed: boolean; error?: unknown };

  constructor(private readonly send: Send) {}

  register(cwd: string | null): Promise<void> {
    const old = this.view;
    old?.work.stop();
    old?.menu.stop();
    const registration = crypto.randomUUID();
    const channel = (command: string, oneAtATime: boolean) => new Reports(
      (payload, revision) => this.send(command, { ...payload, registration, revision }), oneAtATime,
    );
    const view = this.view = {
      cwd,
      work: channel("project_exit_work", false),
      menu: channel("project_activity", true),
      failed: false,
    };
    // On retry the effects may still have the same inputs. Replay their last
    // snapshot for this identity after registration succeeds.
    if (old?.cwd === cwd) {
      if (old.work.latest) void view.work.put(old.work.latest).catch(() => {});
      if (old.menu.latest) void view.menu.put(old.menu.latest).catch(() => {});
    }
    const result = this.registrations.then(() => this.send("project_register", { cwd, registration })).then(() => {
      if (this.view === view) { view.work.enable(); view.menu.enable(); }
    }, (error: unknown) => {
      if (this.view === view) {
        this.view.failed = true;
        this.view.error = error;
        view.work.registrationFailed(error);
        view.menu.registrationFailed(error);
      }
      throw error;
    });
    this.registrations = result.catch(() => {});
    return result;
  }

  work(cwd: string, activity: ProjectActivity, work: ProjectExitWork): Promise<void> {
    if (this.view?.cwd !== cwd) return Promise.resolve();
    const view = this.view;
    const done = view.work.put({ activity, work });
    if (view.failed) view.work.registrationFailed(view.error);
    return done;
  }

  sessions(cwd: string, sessions: ActiveProjectSession[]): Promise<void> {
    if (this.view?.cwd !== cwd) return Promise.resolve();
    const view = this.view;
    const done = view.menu.put({ sessions });
    if (view.failed) view.menu.registrationFailed(view.error);
    return done;
  }
}
