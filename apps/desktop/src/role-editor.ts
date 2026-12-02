import type { AgentRole, Command, Project, RoleInstructionState, RoleInstructionPreview } from '../../../packages/contracts/src/index';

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
  preview: RoleInstructionPreview | null = null;
  previewOpen = false;
  previewBusy = false;
  previewError = '';
  private previewGeneration = 0;
  private generation = 0;
  private disposed = false;
  private invalidatePreview() {
    this.previewGeneration++; this.preview = null; this.previewBusy = false; this.previewError = '';
  }
  setPreviewOpen(open: boolean) {
    if (this.disposed || this.previewOpen === open) return;
    this.previewOpen = open;
    this.invalidatePreview();
    if (open) void this.refreshPreview();
  }
  get previewChanged() {
    return !!this.preview && !!this.state &&
      (this.preview.digest !== this.state.digest || (this.preview.source === 'unavailable' ? 'error' : this.preview.source) !== this.state.source);
  }
  async refreshPreview() {
    if (this.disposed || !this.previewOpen || this.busy) return;
    const generation = ++this.previewGeneration;
    const projectId = this.project.id, repositoryPath = this.project.repo_path, role = this.role;
    this.preview = null; this.previewBusy = true; this.previewError = '';
    try {
      const result = await this.send<RoleInstructionPreview>({ type: 'project.roles.preview', projectId, role });
      if (generation !== this.previewGeneration || this.disposed || !this.previewOpen ||
        this.project.id !== projectId || this.project.repo_path !== repositoryPath || this.role !== role) return;
      if (result.projectId !== projectId || result.role !== role) throw new Error('Preview identity mismatch.');
      this.preview = result;
    } catch {
      if (generation === this.previewGeneration && !this.disposed) this.previewError = 'Instruction preview could not be loaded. Retry to read saved guidance.';
    } finally { if (generation === this.previewGeneration) this.previewBusy = false; }
  }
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
    this.invalidatePreview();
    const generation = ++this.generation;
    this.generalEditable = false; this.busy = true; this.error = ''; this.notice = '';
    try {
      const state = await this.send<RoleInstructionState>({ type: 'project.roles.get', projectId: this.project.id, role: this.role });
      if (generation === this.generation) this.accept(state);
    } catch (error) { if (generation === this.generation) this.error = (error as Error).message; }
    finally { if (generation === this.generation) { this.busy = false; if (this.previewOpen) void this.refreshPreview(); } }
  }
  confirmGeneralEdit() { if (this.state?.document && !this.busy) this.generalEditable = true; }
  async save(restore = false) {
    if (!this.state || this.busy || restore && !this.state.canRestore || !restore && !this.state.document) return;
    this.invalidatePreview();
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
    finally { if (generation === this.generation) { this.busy = false; if (this.previewOpen) void this.refreshPreview(); } }
  }
  dispose() { this.disposed = true; this.generation++; this.previewOpen = false; this.invalidatePreview(); }
}
