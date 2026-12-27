#!/usr/bin/env node
import { readFileSync } from 'node:fs';

function respond(decision, reason) {
  const output = reason ? { decision, reason } : { decision };
  process.stdout.write(`${JSON.stringify(output)}\n`);
  process.exit(0);
}

const WRITE_TOOLS = new Set([
  'write_file',
  'write_to_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
]);

const FILE_TOOLS = new Set(['read_file', 'view_file', ...WRITE_TOOLS]);

function checkFileGuard(toolName, args) {
  const rawPath = String(args?.Path ?? args?.TargetFile ?? args?.AbsolutePath ?? '');
  if (!rawPath) {
    return;
  }

  const normalizedPath = rawPath.replace(/\\/g, '/');

  // [DENY] Cấm tuyệt đối đọc/ghi bí mật Production
  if (/(^|\/)\.env\.production(\.|$)/i.test(normalizedPath)) {
    respond(
      'deny',
      '[SafetyHook] Cấm đọc hoặc chỉnh sửa .env.production. Chỉ làm việc trên .env.example, .env.development hoặc .env.test.',
    );
  }

  // [DENY] Cấm sửa tay file SQL migration đã sinh
  if (
    WRITE_TOOLS.has(toolName) &&
    /(^|\/)libs\/infrastructure\/database\/migrations\/[^/]+\.sql$/i.test(normalizedPath)
  ) {
    respond(
      'deny',
      '[SafetyHook] Cấm sửa tay hoặc ghi đè file SQL migration trong libs/infrastructure/database/migrations/. Hãy cập nhật schema TypeScript và chạy "yarn db:generate".',
    );
  }

  // [FORCE_ASK] Bắt buộc xin phê duyệt con người nếu AI chạm vào sửa chính hệ thống rào chắn bảo vệ
  if (
    WRITE_TOOLS.has(toolName) &&
    /(^|\/)(\.agents\/hooks\.json|scripts\/ai-hooks\/[^/]+|eslint\.config\.mjs)$/i.test(
      normalizedPath,
    )
  ) {
    respond(
      'force_ask',
      '[PermissionGuard] Tác vụ nhạy cảm: AI đang yêu cầu chỉnh sửa file cấu hình Rào chắn An ninh / Kiến trúc (hooks.json, ai-hooks, eslint.config.mjs). Vui lòng kiểm tra kỹ trước khi phê duyệt.',
    );
  }
}

function checkCommandGuard(args) {
  const cmd = String(args?.CommandLine ?? args?.command ?? '');
  if (!cmd) {
    return;
  }

  // 1. TẦNG DENY (CHẶN CỨNG 100%)
  if (/\.env\.production(\.|\b|$)/i.test(cmd)) {
    respond(
      'deny',
      '[SafetyHook] Cấm truy cập hoặc in nội dung file .env.production qua dòng lệnh.',
    );
  }

  if (
    /(^|[;&|]\s*|\n\s*)(npm\s+(install|i|add|remove|uninstall|ci|update|run|test|start|build)\b|pnpm\b)/m.test(
      cmd,
    )
  ) {
    respond(
      'deny',
      '[SafetyHook] Dự án trendify-backend khóa cứng package manager là "yarn". Vui lòng đổi câu lệnh sang "yarn ..." để không làm lệch yarn.lock.',
    );
  }

  const isDockerVolumeWipe =
    /\byarn\s+docker:reset\b/.test(cmd) ||
    /\bdocker(?:\s+compose|-compose)\b[^\n;&|]*\bdown\b[^\n;&|]*(?:\s-[a-zA-Z]*v\b|\s--volumes\b)/.test(
      cmd,
    ) ||
    /\bdocker\s+volume\s+(?:rm|prune)\b/.test(cmd);

  if (isDockerVolumeWipe || /\bDROP\s+DATABASE\b/i.test(cmd)) {
    respond(
      'deny',
      '[SafetyHook] Chặn lệnh xóa Volume Docker hoặc DROP DATABASE để bảo vệ dữ liệu trendify_dev. Nếu thực sự cần reset toàn bộ DB local, hãy báo người dùng tự chạy ngoài terminal.',
    );
  }

  if (
    /\b(rm|mv|unlink)\b[^\n;&|]*libs\/infrastructure\/database\/migrations\/[^\n;&|]*\.sql/i.test(
      cmd,
    )
  ) {
    respond(
      'deny',
      '[SafetyHook] Cấm xóa file SQL migration trong libs/infrastructure/database/migrations/.',
    );
  }

  // 2. TẦNG FORCE_ASK (TÁC VỤ NHẠY CẢM — BẮT BUỘC BẬT BẢNG XIN PHÊ DUYỆT CON NGƯỜI)
  if (/(^|[;&|]\s*|\n\s*)yarn\s+(add|remove|upgrade)\b/m.test(cmd)) {
    respond(
      'force_ask',
      '[PermissionGuard] Tác vụ nhạy cảm: AI đang yêu cầu cài thêm, gỡ bỏ hoặc nâng cấp thư viện trong package.json. Vui lòng phê duyệt nếu đúng chủ trương.',
    );
  }

  if (
    /(^|[;&|]\s*|\n\s*)git\s+(push\b|reset\s+--hard\b|clean\b|checkout\s+--\b|restore\b|branch\s+-D\b|rebase\b|merge\b)/m.test(
      cmd,
    )
  ) {
    respond(
      'force_ask',
      '[PermissionGuard] Tác vụ nhạy cảm: AI đang yêu cầu thực hiện lệnh Git đẩy code lên remote hoặc ghi đè/xóa thay đổi cục bộ. Vui lòng kiểm tra kỹ trước khi phê duyệt.',
    );
  }
}

try {
  const rawStdin = readFileSync(0, 'utf8').trim();
  if (!rawStdin) {
    respond('allow');
  }

  const payload = JSON.parse(rawStdin);
  const toolName = String(payload?.toolCall?.name ?? '').toLowerCase();
  const toolArgs = payload?.toolCall?.args ?? {};

  if (FILE_TOOLS.has(toolName)) {
    checkFileGuard(toolName, toolArgs);
  }

  if (toolName === 'run_command') {
    checkCommandGuard(toolArgs);
  }

  respond('allow');
} catch {
  // Nếu payload không đúng định dạng mong đợi, fail-open an toàn để không làm treo vòng lặp Agent
  respond('allow');
}
