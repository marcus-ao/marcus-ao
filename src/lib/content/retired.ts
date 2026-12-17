import retired from '@manifests/retired-hashes.json';
import retiredPaths from '@manifests/retired-paths.json';

// 旧地址不复用。只保留文件名和摘要，用于构建阻断及对外路径巡检。
export const retiredAssets: string[] = retiredPaths;

const names = new Set(retiredAssets);
export const retiredPath = (key: string) => names.has(key.toLowerCase().split('/').slice(-2).join('/'));
export const retiredBytes = (hash: string) => retired.includes(hash);
