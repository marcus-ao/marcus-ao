import path from 'node:path';
import { fileURLToPath } from 'node:url';

// src/lib/config/paths.ts 距离仓库根目录固定为 3 层（src -> lib -> config）
export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const resolveFromRoot = (...segments: string[]) => path.join(PROJECT_ROOT, ...segments);
