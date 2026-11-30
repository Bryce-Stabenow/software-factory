/** All names must be single directory entries. Parent descriptors are pinned by the caller. */
export function open(parent: number, name: string, flags: number, mode?: number): number;
export function mkdir(parent: number, name: string, mode: number): void;
export function rename(from: number, name: string, to: number, target: string): void;
export function link(from: number, name: string, to: number, target: string): void;
export function unlink(parent: number, name: string, directory?: boolean): void;
