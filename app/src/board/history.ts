// Undo/redo stack for a whiteboard. Each command knows how to undo and redo
// itself against the database; the canvas reloads from the DB afterwards, so
// the screen can never drift from what is stored.

export interface Command {
  label: string;
  undo(): Promise<unknown>;
  redo(): Promise<unknown>;
}

export class History {
  private past: Command[] = [];
  private future: Command[] = [];
  private busy = false;

  constructor(
    private readonly onChange: () => void,
    private readonly limit = 200,
  ) {}

  get canUndo() {
    return this.past.length > 0 && !this.busy;
  }
  get canRedo() {
    return this.future.length > 0 && !this.busy;
  }
  get undoLabel() {
    return this.past.at(-1)?.label;
  }
  get redoLabel() {
    return this.future.at(-1)?.label;
  }

  push(cmd: Command) {
    this.past.push(cmd);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
    this.onChange();
  }

  /** Run the newest command's undo. A failing command is dropped (its target is gone). */
  async undo() {
    const cmd = this.busy ? undefined : this.past.pop();
    if (!cmd) return;
    this.busy = true;
    try {
      await cmd.undo();
      this.future.push(cmd);
    } finally {
      this.busy = false;
      this.onChange();
    }
  }

  async redo() {
    const cmd = this.busy ? undefined : this.future.pop();
    if (!cmd) return;
    this.busy = true;
    try {
      await cmd.redo();
      this.past.push(cmd);
    } finally {
      this.busy = false;
      this.onChange();
    }
  }
}
