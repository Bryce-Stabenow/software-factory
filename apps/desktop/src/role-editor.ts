import type { AgentRole, Command, Project, RoleInstructionState } from '../../../packages/contracts/src/index';

type Send = <T>(command: Command) => Promise<T>;
export class RoleEditor {
  project: Pick<Project, 'id' | 'name' | 'repo_path'>;
  role: AgentRole = 'scope-planning';
  state: RoleInstructionState | null = null;
  general = '';
  nonessential = '';
  generalEditable = false;
  busy = false;
  error = '';
  notice = '';
  private generation = 0;
  constructor(project: Pick<Project, 'id' | 'name' | 'repo_path'>, private send: Send) { this.project = project; }
  get dirty() { return !!this.state?.document && (this.general !== this.state.document.general || this.nonessential !== this.state.document.nonessential); }
  async select(project: Pick<Project, 'id' | 'name' | 'repo_path'>, role: AgentRole) {
    this.project = project; this.role = role; this.state = null; this.general = ''; this.nonessential = '';
    await this.load();
  }
  private accept(state: RoleInstructionState) {
    this.state = state; this.general = state.document?.general ?? ''; this.nonessential = state.document?.nonessential ?? '';
    this.generalEditable = false;
  }
  async load() {
    const generation = ++this.generation;
    this.generalEditable = false; this.busy = true; this.error = ''; this.notice = '';
    try {
      const state = await this.send<RoleInstructionState>({ type: 'project.roles.get', projectId: this.project.id, role: this.role });
      if (generation === this.generation) this.accept(state);
    } catch (error) { if (generation === this.generation) this.error = (error as Error).message; }
    finally { if (generation === this.generation) this.busy = false; }
  }
  confirmGeneralEdit() { if (this.state?.document && !this.busy) this.generalEditable = true; }
  async save(restore = false) {
    if (!this.state || this.busy || restore && !this.state.canRestore || !restore && !this.state.document) return;
    const generation = ++this.generation;
    this.busy = true; this.error = ''; this.notice = '';
    const common = { projectId: this.project.id, role: this.role, expectedDigest: this.state.digest };
    try {
      const state = await this.send<RoleInstructionState>(restore ? { type: 'project.roles.restore', ...common } : {
        type: 'project.roles.save', ...common, document: { version: 1, general: this.generalEditable ? this.general : this.state.document!.general, nonessential: this.nonessential },
      });
      if (generation === this.generation) {
        this.accept(state);
        this.notice = 'Saved in this repository. Applies to the next invocation, including queued work, later stages and retries. Current invocations keep their captured instructions.';
      }
    } catch (error) { if (generation === this.generation) this.error = (error as Error).message; }
    finally { if (generation === this.generation) this.busy = false; }
  }
  dispose() { this.generation++; }
}
