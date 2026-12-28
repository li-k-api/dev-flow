import {
  BookOpen,
  Braces,
  Container,
  Database,
  FileArchive,
  FileCode2,
  FileCog,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  GitBranch,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Lock,
  Palette,
} from 'lucide-react';

interface FileIconProps {
  name: string;
  ext?: string;
  className?: string;
}

const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.bmp',
  '.avif',
]);

export function FileIcon({ name, ext = '', className = 'h-3.5 w-3.5 shrink-0' }: FileIconProps) {
  const lowerName = name.toLowerCase();
  const lowerExt = ext.toLowerCase();

  // Special filenames first
  if (
    lowerName === 'dockerfile' ||
    lowerName.startsWith('dockerfile.') ||
    lowerName.startsWith('docker-compose')
  ) {
    return <Container className={`${className} text-sky-500`} />;
  }
  if (lowerName === '.gitignore' || lowerName === '.gitattributes' || lowerName === '.gitmodules') {
    return <GitBranch className={`${className} text-orange-500`} />;
  }
  if (lowerName === '.env' || lowerName.startsWith('.env.')) {
    return <KeyRound className={`${className} text-amber-500`} />;
  }
  if (lowerName === 'package-lock.json' || lowerExt === '.lock') {
    return <Lock className={`${className} text-[var(--ui-muted)]`} />;
  }
  if (
    lowerName === 'tsconfig.json' ||
    lowerName.startsWith('tsconfig.') ||
    lowerName.startsWith('vite.config.') ||
    lowerName.startsWith('eslint') ||
    lowerName.startsWith('prettier')
  ) {
    return <FileCog className={`${className} text-slate-400`} />;
  }

  // Extension-based icons
  if (lowerExt === '.ts' || lowerExt === '.tsx' || lowerExt === '.mts' || lowerExt === '.cts') {
    return <FileCode2 className={`${className} text-blue-500`} />;
  }
  if (lowerExt === '.js' || lowerExt === '.jsx' || lowerExt === '.mjs' || lowerExt === '.cjs') {
    return <FileCode2 className={`${className} text-amber-400`} />;
  }
  if (lowerExt === '.html' || lowerExt === '.htm') {
    return <Globe className={`${className} text-orange-500`} />;
  }
  if (lowerExt === '.css' || lowerExt === '.scss' || lowerExt === '.sass' || lowerExt === '.less') {
    return <Palette className={`${className} text-violet-400`} />;
  }
  if (lowerExt === '.json' || lowerExt === '.jsonc') {
    return <Braces className={`${className} text-amber-500`} />;
  }
  if (lowerExt === '.md' || lowerExt === '.mdx' || lowerExt === '.markdown') {
    return <BookOpen className={`${className} text-sky-400`} />;
  }
  if (lowerExt === '.csv' || lowerExt === '.tsv') {
    return <FileSpreadsheet className={`${className} text-emerald-500`} />;
  }
  if (lowerExt === '.pdf') {
    return <FileText className={`${className} text-rose-500`} />;
  }
  if (
    lowerExt === '.yml' ||
    lowerExt === '.yaml' ||
    lowerExt === '.toml' ||
    lowerExt === '.ini' ||
    lowerExt === '.conf' ||
    lowerExt === '.xml'
  ) {
    return <FileCog className={`${className} text-slate-400`} />;
  }
  if (lowerExt === '.sh' || lowerExt === '.bash' || lowerExt === '.zsh' || lowerExt === '.ps1') {
    return <FileTerminal className={`${className} text-emerald-500`} />;
  }
  if (lowerExt === '.sql' || lowerExt === '.sqlite' || lowerExt === '.db') {
    return <Database className={`${className} text-cyan-500`} />;
  }
  if (
    lowerExt === '.zip' ||
    lowerExt === '.tar' ||
    lowerExt === '.gz' ||
    lowerExt === '.tgz' ||
    lowerExt === '.rar' ||
    lowerExt === '.7z'
  ) {
    return <FileArchive className={`${className} text-[var(--ui-muted)]`} />;
  }
  if (IMAGE_EXTS.has(lowerExt)) {
    return <ImageIcon className={`${className} text-pink-400`} />;
  }
  if (lowerExt === '.txt' || lowerExt === '.log') {
    return <FileText className={`${className} text-[var(--ui-muted)]`} />;
  }
  return <FileCode2 className={`${className} text-[var(--ui-muted)]`} />;
}
