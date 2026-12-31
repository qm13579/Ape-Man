// 仅用于 scripts/ 下的 Node 命令行脚本类型检查（项目不依赖 @types/node）
declare const process: {
  argv: string[];
  exit(code?: number): never;
};
