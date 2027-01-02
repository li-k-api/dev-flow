import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, isAbsolute, relative } from 'node:path';
import { renderMermaidToSafeSvg } from '../../../../src/diagram-render.mjs';
import { findOwningSubRepo } from '../../../../src/git.mjs';
import { buildHtmlPreviewDocument } from '../../../../src/html-source-map.mjs';
import { buildSvgPreviewDocumentWithCsp } from '../../../../src/svg-source-map.mjs';
import { ASSET_MIME_TYPES, readBodyJson, sendJson } from '../http.mjs';
import {
  buildWorkspaceFileTree,
  DEFAULT_CONTENT_SEARCH_LIMIT,
  DEFAULT_SEARCH_LIMIT,
  detectPreviewKind,
  HTML_EXTS,
  IMAGE_EXTS,
  isInsideGitDir,
  listWorkspaceDir,
  looksBinary,
  MAX_CONTENT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  MIN_CONTENT_QUERY_LEN,
  normalizeRelPath,
  resolveWorkspaceFile,
  SVG_EXTS,
  searchWorkspaceContent,
  searchWorkspaceFiles,
} from '../workspace-files.mjs';

const BROWSER_OPEN_EXTS = new Set([
  '.html',
  '.htm',
  '.pdf',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.bmp',
  '.avif',
  '.mp4',
  '.webm',
  '.ogg',
  '.mp3',
  '.wav',
]);

const MAX_TEXT_FILE_BYTES = 1024 * 1024;
const MAX_DIAGRAM_BLOCKS_PER_REQUEST = 20;
const MAX_DIAGRAM_CACHE_ENTRIES = 100;
const diagramRenderCache = new Map();
// Sandbox for workspace documents served to previews: scripts and forms run, but in an
// opaque origin with no access to the sidecar's API, storage or the panel around it.
const PREVIEW_SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-modals allow-popups';

/** Version token for a file's bytes; the editor sends it back so saves can detect outside changes. */
function hashFileContent(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

/** True when the bytes are valid UTF-8 that round-trips exactly, so editing can't corrupt them. */
function isLosslessUtf8(buf, text) {
  return Buffer.byteLength(text, 'utf-8') === buf.length && Buffer.from(text, 'utf-8').equals(buf);
}

export function registerFilesRoutes(router, ctx) {
  const {
    git,
    openExternal,
    getPort,
    resolveRepoContext,
    invalidateGitContextCache,
    getWorkspaceWorkingTreeStatus,
    resolveWorkspaceRoot,
    previewKeyedUrl,
    parseRawFileUrl,
    syncState,
  } = ctx;

  // Workspace File Explorer & HTML Preview API
  router.add('GET', '/api/files/tree', async ({ res, url }) => {
    const rawRepo = url.searchParams.get('repoPath');
    const rootReal = resolveWorkspaceRoot(rawRepo);
    const includeIgnored = url.searchParams.get('includeIgnored') === '1';
    const dirParam = url.searchParams.get('dir')?.trim() || '';
    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });
    const statusResult = await getWorkspaceWorkingTreeStatus(rootReal, gitInfo);
    const statusFiles = statusResult.files || [];

    const dirtyBySubRepo = new Map();
    for (const item of statusFiles) {
      if (item?.subRepo) {
        dirtyBySubRepo.set(item.subRepo, (dirtyBySubRepo.get(item.subRepo) || 0) + 1);
      }
    }
    const subRepoByRelPath = new Map();
    const enrichedSubRepos = Array.isArray(gitInfo.subRepos)
      ? gitInfo.subRepos.map((sr) => {
          const normRel = normalizeRelPath(sr.relPath);
          const dirtyCount = dirtyBySubRepo.has(normRel)
            ? dirtyBySubRepo.get(normRel)
            : (sr.dirtyCount ?? 0);
          const enriched = { ...sr, dirtyCount };
          if (normRel) subRepoByRelPath.set(normRel, enriched);
          return enriched;
        })
      : [];

    if (dirParam) {
      const dirPayload = await listWorkspaceDir(rootReal, dirParam, {
        includeIgnored,
        statusEntries: statusFiles,
        subRepoByRelPath: subRepoByRelPath.size > 0 ? subRepoByRelPath : null,
      });
      sendJson(res, 200, {
        isGitRepo: Boolean(gitInfo.isGitRepo),
        isMultiRepo: Boolean(gitInfo.isMultiRepo),
        rootPath: rootReal,
        ...dirPayload,
      });
      return;
    }
    const treePayload = await buildWorkspaceFileTree(rootReal, {
      includeIgnored,
      statusEntries: statusFiles,
      subRepoByRelPath: subRepoByRelPath.size > 0 ? subRepoByRelPath : null,
    });
    let gitOperation = null;
    if (
      statusFiles.some((f) => f?.status === 'U') &&
      typeof git.getRepoOperationState === 'function'
    ) {
      if (gitInfo.isGitRepo && gitInfo.repoPath) {
        gitOperation = await git.getRepoOperationState(gitInfo.repoPath).catch(() => null);
      } else if (gitInfo.isMultiRepo) {
        const conflictSubRel = statusFiles.find((f) => f?.status === 'U' && f?.subRepo)?.subRepo;
        const conflictSub = conflictSubRel ? subRepoByRelPath.get(conflictSubRel) : null;
        if (conflictSub?.repoPath) {
          gitOperation = await git.getRepoOperationState(conflictSub.repoPath).catch(() => null);
        }
      }
    }
    sendJson(res, 200, {
      isGitRepo: Boolean(gitInfo.isGitRepo),
      isMultiRepo: Boolean(gitInfo.isMultiRepo),
      subRepos: enrichedSubRepos,
      gitOperation,
      ...treePayload,
    });
    return;
  });

  router.add('GET', '/api/files/search', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const q = url.searchParams.get('q') || '';
    if (!q.trim()) {
      sendJson(res, 200, { query: '', results: [], truncated: false });
      return;
    }
    const includeIgnored = url.searchParams.get('includeIgnored') === '1';
    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit ? Number(rawLimit) : DEFAULT_SEARCH_LIMIT;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.trunc(parsedLimit), MAX_SEARCH_LIMIT)
        : DEFAULT_SEARCH_LIMIT;
    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });
    const statusResult = await getWorkspaceWorkingTreeStatus(rootReal, gitInfo);
    const searchPayload = await searchWorkspaceFiles(rootReal, q, {
      includeIgnored,
      statusEntries: statusResult.files || [],
      limit,
    });
    sendJson(res, 200, searchPayload);
    return;
  });

  router.add('GET', '/api/files/search-content', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const q = url.searchParams.get('q') || '';
    if (q.trim().length < MIN_CONTENT_QUERY_LEN) {
      sendJson(res, 200, { query: q.trim(), results: [], truncated: false, scannedFiles: 0 });
      return;
    }
    const includeIgnored = url.searchParams.get('includeIgnored') === '1';
    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit ? Number(rawLimit) : DEFAULT_CONTENT_SEARCH_LIMIT;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.trunc(parsedLimit), MAX_CONTENT_SEARCH_LIMIT)
        : DEFAULT_CONTENT_SEARCH_LIMIT;
    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });
    const statusResult = await getWorkspaceWorkingTreeStatus(rootReal, gitInfo);
    const payload = await searchWorkspaceContent(rootReal, q, {
      includeIgnored,
      statusEntries: statusResult.files || [],
      limit,
    });
    sendJson(res, 200, payload);
    return;
  });

  router.add('GET', '/api/files/content', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const reqPath = url.searchParams.get('path') || '';
    const includeDiff = url.searchParams.get('includeDiff') !== '0';
    // Commit to diff against instead of HEAD (the branch's merge-base in "PR 전체" view).
    const rawDiffBase = url.searchParams.get('diffBase')?.trim() || '';
    if (rawDiffBase && !/^[0-9a-f]{7,40}$/i.test(rawDiffBase)) {
      sendJson(res, 400, { error: 'Invalid diffBase' });
      return;
    }
    const diffBase = rawDiffBase || null;
    const { targetAbs, relPath } = resolveWorkspaceFile(rootReal, reqPath, {
      allowMissing: true,
    });
    const fileExists = existsSync(targetAbs);
    let stat = null;
    if (fileExists) {
      stat = statSync(targetAbs);
      if (!stat.isFile()) {
        sendJson(res, 400, { error: 'Path is not a file' });
        return;
      }
    }

    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });

    let diffRepoPath = null;
    let diffRelPath = null;
    let fileStatus = null;

    if (gitInfo.isGitRepo) {
      diffRepoPath = rootReal;
      if (typeof git.getFileWorkingTreeStatus === 'function') {
        fileStatus = await git.getFileWorkingTreeStatus(rootReal, relPath);
      } else if (typeof git.getWorkingTreeStatus === 'function') {
        const statusResult = await git.getWorkingTreeStatus(rootReal);
        const normReqNfc = relPath.normalize('NFC');
        fileStatus =
          (statusResult.files || []).find((f) => {
            const normFile = normalizeRelPath(f.path);
            return normFile === relPath || normFile.normalize('NFC') === normReqNfc;
          }) || null;
      }
      diffRelPath = fileStatus?.path ? normalizeRelPath(fileStatus.path) : relPath;
    } else if (
      gitInfo.isMultiRepo &&
      Array.isArray(gitInfo.subRepos) &&
      gitInfo.subRepos.length > 0
    ) {
      const owned = findOwningSubRepo(gitInfo.subRepos, relPath);
      if (owned?.repoRelPath) {
        diffRepoPath = owned.subRepo.repoPath;
        diffRelPath = owned.repoRelPath;
        let rawStatus = null;
        if (typeof git.getFileWorkingTreeStatus === 'function') {
          rawStatus = await git.getFileWorkingTreeStatus(owned.subRepo.repoPath, owned.repoRelPath);
        } else if (typeof git.getWorkingTreeStatus === 'function') {
          const statusResult = await git.getWorkingTreeStatus(owned.subRepo.repoPath);
          const ownedNfc = owned.repoRelPath.normalize('NFC');
          rawStatus =
            (statusResult.files || []).find((f) => {
              const normFile = normalizeRelPath(f.path);
              return normFile === owned.repoRelPath || normFile.normalize('NFC') === ownedNfc;
            }) || null;
        }
        if (rawStatus) {
          diffRelPath = normalizeRelPath(rawStatus.path);
          const subRel = normalizeRelPath(owned.subRepo.relPath);
          const oldRel = rawStatus.oldPath ? normalizeRelPath(rawStatus.oldPath) : '';
          fileStatus = {
            ...rawStatus,
            path: relPath,
            oldPath: oldRel ? `${subRel}/${oldRel}` : null,
            subRepo: subRel,
          };
        }
      }
    }

    if (!fileExists && fileStatus?.status !== 'D' && !diffBase) {
      throw Object.assign(new Error('File not found'), { status: 404 });
    }

    const ext = extname(relPath).toLowerCase();
    const isImage = IMAGE_EXTS.has(ext);
    const isHtml = HTML_EXTS.has(ext);
    const isSvg = SVG_EXTS.has(ext);
    const previewKind = detectPreviewKind(relPath, ext);

    if (!fileExists) {
      const diff =
        includeDiff && diffRepoPath && diffRelPath && typeof git.getFileDiff === 'function'
          ? await git.getFileDiff(diffRepoPath, diffRelPath, { base: diffBase })
          : '';
      sendJson(res, 200, {
        path: relPath,
        ext,
        size: 0,
        isBinary: false,
        isImage,
        isHtml,
        isSvg,
        previewKind,
        deleted: true,
        tooLarge: false,
        lineCount: 0,
        content: null,
        status: fileStatus,
        diff,
      });
      return;
    }

    const isBinaryPreviewAsset = (isImage && ext !== '.svg') || previewKind === 'pdf';
    const baseRef = diffBase || 'HEAD';
    const basePath = fileStatus?.oldPath || relPath;
    const hasBaseRevision = Boolean(
      (isImage || isSvg) &&
        diffRepoPath &&
        fileStatus?.status !== '?' &&
        fileStatus?.status !== 'A',
    );
    if (isBinaryPreviewAsset) {
      sendJson(res, 200, {
        path: relPath,
        ext,
        size: stat.size,
        isBinary: true,
        isImage,
        isHtml: false,
        previewKind,
        deleted: false,
        tooLarge: false,
        lineCount: 0,
        content: null,
        status: fileStatus,
        diff: '',
        ...(isImage ? { baseRef, basePath, hasBaseRevision } : {}),
      });
      return;
    }

    if (stat.size > MAX_TEXT_FILE_BYTES) {
      sendJson(res, 200, {
        path: relPath,
        ext,
        size: stat.size,
        isBinary: false,
        isImage,
        isHtml,
        previewKind,
        deleted: false,
        tooLarge: true,
        lineCount: 0,
        content: null,
        status: fileStatus,
        diff: '',
      });
      return;
    }

    const buf = readFileSync(targetAbs);
    const isBinary = looksBinary(buf);
    const content = isBinary ? null : buf.toString('utf-8');
    const lineCount = content === null ? 0 : content === '' ? 0 : content.split(/\r?\n/).length;

    let diff = '';
    if (includeDiff && (fileStatus || diffBase)) {
      if (diffRepoPath && diffRelPath && typeof git.getFileDiff === 'function') {
        diff = await git.getFileDiff(diffRepoPath, diffRelPath, { base: diffBase });
      }
      if (!diff && fileStatus?.status === '?' && content !== null) {
        const lines = content === '' ? [] : content.split(/\r?\n/);
        diff = [
          `--- /dev/null`,
          `+++ b/${relPath}`,
          `@@ -0,0 +1,${lines.length} @@`,
          ...lines.map((l) => `+${l}`),
        ].join('\n');
      }
    }

    const previewPath = isHtml || isSvg ? previewKeyedUrl(rootReal, relPath, 'preview') : null;

    sendJson(res, 200, {
      path: relPath,
      ext,
      size: stat.size,
      isBinary,
      isImage,
      isHtml,
      isSvg,
      previewKind,
      deleted: false,
      tooLarge: false,
      lineCount,
      content,
      contentHash: hashFileContent(buf),
      editable: content !== null && !isInsideGitDir(relPath) && isLosslessUtf8(buf, content),
      blameAvailable: Boolean(
        diffRepoPath &&
          !isBinary &&
          !isInsideGitDir(relPath) &&
          fileStatus?.status !== '?' &&
          fileStatus?.status !== 'A',
      ),
      blameRepoPath: diffRepoPath,
      ...(isImage || isSvg ? { baseRef, basePath, hasBaseRevision } : {}),
      status: fileStatus,
      diff,
      previewUrl: previewPath,
      previewAbsoluteUrl: previewPath ? `http://127.0.0.1:${getPort()}${previewPath}` : null,
    });
    return;
  });

  // Serve the file's bytes at a specific git ref (`HEAD` or commit SHA) for visual image/SVG diff.
  router.add('GET', '/api/files/raw-at-ref', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const reqPath = url.searchParams.get('path') || '';
    const ref = url.searchParams.get('ref')?.trim() || 'HEAD';
    if (ref !== 'HEAD' && !/^[0-9a-f]{7,40}$/i.test(ref)) {
      sendJson(res, 400, { error: 'Invalid git ref' });
      return;
    }
    const { relPath } = resolveWorkspaceFile(rootReal, reqPath, { allowMissing: true });
    if (isInsideGitDir(relPath)) {
      sendJson(res, 403, { error: 'Files inside .git cannot be read' });
      return;
    }
    const { git: gitInfo } = await resolveRepoContext(rootReal, {
      includeStatus: false,
      includeMerge: false,
    });
    let owningRepoPath = null;
    let owningRelPath = null;
    if (gitInfo.isGitRepo && gitInfo.repoPath) {
      owningRepoPath = rootReal;
      owningRelPath = relPath;
    } else if (
      gitInfo.isMultiRepo &&
      Array.isArray(gitInfo.subRepos) &&
      gitInfo.subRepos.length > 0
    ) {
      const owned = findOwningSubRepo(gitInfo.subRepos, relPath);
      if (owned?.repoRelPath) {
        owningRepoPath = owned.subRepo.repoPath;
        owningRelPath = owned.repoRelPath;
      }
    }
    if (!owningRepoPath || !owningRelPath || typeof git.getFileAtRef !== 'function') {
      sendJson(res, 404, { error: 'Base revision not found' });
      return;
    }
    const buf = await git.getFileAtRef(owningRepoPath, owningRelPath, ref);
    if (!buf) {
      sendJson(res, 404, { error: 'Base revision not found' });
      return;
    }
    const mime = ASSET_MIME_TYPES[extname(relPath).toLowerCase()] || 'application/octet-stream';
    const headers = { 'Content-Type': mime, 'Cache-Control': 'no-store' };
    if (/^(text\/html|image\/svg\+xml|application\/xml|text\/xml|application\/xhtml)/.test(mime)) {
      headers['Content-Security-Policy'] = PREVIEW_SANDBOX_CSP;
    }
    res.writeHead(200, headers);
    res.end(buf);
    return;
  });

  // Diff two workspace files against each other (picked together in the file tree).
  router.add('GET', '/api/files/compare', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const sides = ['left', 'right'].map((key) => {
      const { targetAbs, relPath } = resolveWorkspaceFile(
        rootReal,
        url.searchParams.get(key) || '',
      );
      const stat = statSync(targetAbs);
      if (!stat.isFile()) {
        throw Object.assign(new Error(`${key} is not a file`), { status: 400 });
      }
      return { targetAbs, relPath, size: stat.size };
    });
    const [left, right] = sides;
    const base = { left: left.relPath, right: right.relPath, diff: '' };

    if (sides.some((side) => side.size > MAX_TEXT_FILE_BYTES)) {
      sendJson(res, 200, { ...base, identical: false, isBinary: false, tooLarge: true });
      return;
    }
    const bufs = sides.map((side) => readFileSync(side.targetAbs));
    if (bufs[0].equals(bufs[1])) {
      sendJson(res, 200, { ...base, identical: true, isBinary: false, tooLarge: false });
      return;
    }
    if (bufs.some(looksBinary)) {
      sendJson(res, 200, { ...base, identical: false, isBinary: true, tooLarge: false });
      return;
    }
    const diff = await git.compareFiles(rootReal, left.relPath, right.relPath);
    sendJson(res, 200, { ...base, diff, identical: !diff, isBinary: false, tooLarge: false });
  });

  // Save an edited text file. Refuses if the file changed since the editor loaded it
  // (baseHash mismatch) unless `force` is set, so outside edits are never silently lost.
  router.add('PUT', '/api/files/content', async ({ req, res }) => {
    const body = await readBodyJson(req, 6 * 1024 * 1024);
    const rootReal = resolveWorkspaceRoot(body.repoPath);
    const { targetAbs, relPath } = resolveWorkspaceFile(rootReal, body.path || '');
    if (isInsideGitDir(relPath)) {
      sendJson(res, 403, { error: 'Files inside .git cannot be edited' });
      return;
    }
    if (typeof body.content !== 'string') {
      sendJson(res, 400, { error: 'content must be a string' });
      return;
    }
    const stat = statSync(targetAbs);
    if (!stat.isFile()) {
      sendJson(res, 400, { error: 'Path is not a file' });
      return;
    }
    const nextBuf = Buffer.from(body.content, 'utf-8');
    if (nextBuf.length > MAX_TEXT_FILE_BYTES || stat.size > MAX_TEXT_FILE_BYTES) {
      sendJson(res, 413, { error: 'File is too large to edit' });
      return;
    }
    const currentBuf = readFileSync(targetAbs);
    if (
      currentBuf.subarray(0, 8192).includes(0) ||
      !isLosslessUtf8(currentBuf, currentBuf.toString('utf-8'))
    ) {
      sendJson(res, 400, { error: 'Only UTF-8 text files can be edited' });
      return;
    }
    const currentHash = hashFileContent(currentBuf);
    if (!body.force && body.baseHash !== currentHash) {
      sendJson(res, 409, {
        error: '파일이 다른 곳에서 변경되었습니다.',
        conflict: true,
        currentHash,
      });
      return;
    }
    // Write in place so the file keeps its permissions, inode and any hard links.
    writeFileSync(targetAbs, nextBuf);
    const saved = statSync(targetAbs);
    invalidateGitContextCache({ refsChanged: false });
    syncState?.bumpGit(rootReal, { refsChanged: false, workingTreeChanged: true });
    sendJson(res, 200, {
      ok: true,
      path: relPath,
      size: saved.size,
      contentHash: hashFileContent(nextBuf),
    });
    return;
  });

  // Create an empty file or a folder (missing parent folders are created too). Never overwrites.
  router.add('POST', '/api/files/create', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const rootReal = resolveWorkspaceRoot(body.repoPath);
    const type = body.type === 'dir' ? 'dir' : body.type === 'file' ? 'file' : null;
    if (!type) {
      sendJson(res, 400, { error: 'type must be "file" or "dir"' });
      return;
    }
    const rawPath =
      typeof body.path === 'string' ? body.path.replace(/\\/g, '/').replace(/\/+$/, '') : '';
    const { targetAbs, relPath } = resolveWorkspaceFile(rootReal, rawPath, { allowMissing: true });
    if (isInsideGitDir(relPath)) {
      sendJson(res, 403, { error: '.git 안에는 만들 수 없습니다.' });
      return;
    }
    if (existsSync(targetAbs)) {
      sendJson(res, 409, { error: `이미 있는 이름입니다: ${relPath}`, exists: true });
      return;
    }
    // The closest folder that already exists must really be inside the workspace
    // (not reached through a symlink) and be a folder, not a file.
    let ancestor = dirname(targetAbs);
    while (!existsSync(ancestor) && ancestor !== dirname(ancestor)) {
      ancestor = dirname(ancestor);
    }
    const ancestorReal = realpathSync(ancestor);
    const ancestorRel = relative(rootReal, ancestorReal);
    if (ancestorRel.startsWith('..') || isAbsolute(ancestorRel)) {
      sendJson(res, 403, { error: 'Path escapes workspace root' });
      return;
    }
    if (!statSync(ancestorReal).isDirectory()) {
      sendJson(res, 400, { error: `폴더가 아닌 경로 아래에는 만들 수 없습니다: ${ancestorRel}` });
      return;
    }
    try {
      if (type === 'dir') {
        mkdirSync(targetAbs, { recursive: true });
      } else {
        mkdirSync(dirname(targetAbs), { recursive: true });
        writeFileSync(targetAbs, '', { flag: 'wx' });
      }
    } catch (err) {
      if (err?.code === 'EEXIST') {
        sendJson(res, 409, { error: `이미 있는 이름입니다: ${relPath}`, exists: true });
        return;
      }
      throw err;
    }
    invalidateGitContextCache({ refsChanged: false });
    syncState?.bumpGit(rootReal, { refsChanged: false, workingTreeChanged: true });
    sendJson(res, 200, { ok: true, path: relPath, type });
    return;
  });

  // Batch check whether linked workspace files still exist on disk (avoids false "missing" on lazy tree).
  router.add('POST', '/api/files/check-exists', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const rootReal = resolveWorkspaceRoot(body?.repoPath);
    const rawPaths = Array.isArray(body?.paths) ? body.paths : [];
    const exists = {};
    const seen = new Set();
    for (const raw of rawPaths) {
      if (seen.size >= 50) break;
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      try {
        const { targetAbs } = resolveWorkspaceFile(rootReal, trimmed, { allowMissing: true });
        exists[trimmed] = existsSync(targetAbs);
      } catch {
        exists[trimmed] = false;
      }
    }
    sendJson(res, 200, { exists });
    return;
  });

  router.add('GET', '/api/files/preview', async ({ res, url }) => {
    const rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
    const reqPath = url.searchParams.get('path') || '';
    const { targetAbs, relPath } = resolveWorkspaceFile(rootReal, reqPath);
    const ext = extname(relPath).toLowerCase();
    const isHtml = HTML_EXTS.has(ext);
    const isSvg = SVG_EXTS.has(ext);
    if (!isHtml && !isSvg) {
      sendJson(res, 400, { error: 'Preview is only supported for HTML and SVG files' });
      return;
    }
    const stat = statSync(targetAbs);
    if (!stat.isFile()) {
      sendJson(res, 400, { error: 'Path is not a file' });
      return;
    }

    const rawSource = readFileSync(targetAbs, 'utf-8');
    if (isSvg) {
      const { html, csp } = buildSvgPreviewDocumentWithCsp(rawSource, { filePath: relPath });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': csp,
      });
      res.end(html);
      return;
    }

    const relDir = dirname(relPath);
    const dirPrefix =
      relDir === '.' ? '' : `${relDir.split('/').map(encodeURIComponent).join('/')}/`;
    const baseHref = `${previewKeyedUrl(rootReal, '')}${dirPrefix}`;

    const doc = buildHtmlPreviewDocument(rawSource, {
      filePath: relPath,
      baseHref,
    });

    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      // An opaque origin even if the page is opened outside the panel's sandboxed iframe.
      'Content-Security-Policy': PREVIEW_SANDBOX_CSP,
    });
    res.end(doc);
    return;
  });

  router.add(
    'GET',
    (p) => p === '/api/files/raw' || p.startsWith('/api/files/raw/'),
    async ({ res, url, pathname }) => {
      let rootReal;
      let relInput;
      if (pathname === '/api/files/raw') {
        rootReal = resolveWorkspaceRoot(url.searchParams.get('repoPath'));
        relInput = url.searchParams.get('path') || '';
      } else {
        const parsed = parseRawFileUrl(pathname);
        if (!parsed) {
          sendJson(res, 400, { error: 'Invalid raw file URL' });
          return;
        }
        relInput = parsed.relPath;
        rootReal = resolveWorkspaceRoot(parsed.rawRoot);
      }

      const { targetAbs, relPath } = resolveWorkspaceFile(rootReal, relInput);
      const stat = statSync(targetAbs);
      if (!stat.isFile()) {
        sendJson(res, 404, { error: 'File not found' });
        return;
      }
      const mime = ASSET_MIME_TYPES[extname(relPath).toLowerCase()] || 'application/octet-stream';
      const headers = { 'Content-Type': mime, 'Cache-Control': 'no-store' };
      // Documents (HTML, SVG, XML) run in an opaque origin, never as the sidecar itself.
      if (
        /^(text\/html|image\/svg\+xml|application\/xml|text\/xml|application\/xhtml)/.test(mime)
      ) {
        headers['Content-Security-Policy'] = PREVIEW_SANDBOX_CSP;
      }
      // Previews run in an opaque origin, so module scripts and fonts they load from their
      // own workspace need CORS. Only the workspace-scoped key URLs get it.
      if (pathname.startsWith('/api/files/raw/_k/')) {
        headers['Access-Control-Allow-Origin'] = '*';
      }
      res.writeHead(200, headers);
      res.end(readFileSync(targetAbs));
      return;
    },
  );

  router.add('POST', '/api/files/open-external', async ({ req, res }) => {
    const body = await readBodyJson(req);
    const rootReal = resolveWorkspaceRoot(body.repoPath);
    const { targetAbs, relPath } = resolveWorkspaceFile(rootReal, body.path || '');
    const stat = statSync(targetAbs);
    if (!stat.isFile()) {
      sendJson(res, 400, { error: 'Path is not a file' });
      return;
    }
    const ext = extname(relPath).toLowerCase();
    if (!BROWSER_OPEN_EXTS.has(ext)) {
      sendJson(res, 400, { error: 'File type is not supported for external browser open' });
      return;
    }
    const port = getPort();
    const targetUrl = `http://127.0.0.1:${port}${previewKeyedUrl(rootReal, relPath)}`;
    await openExternal(targetUrl);
    sendJson(res, 200, { ok: true, url: targetUrl });
    return;
  });

  // Offline Mermaid diagram batch rendering with LRU caching and per-block error isolation.
  router.add('POST', '/api/diagrams/render', async ({ req, res }) => {
    const body = await readBodyJson(req, 1024 * 1024);
    const theme = body?.theme === 'dark' ? 'dark' : 'light';
    const rawBlocks = Array.isArray(body?.blocks) ? body.blocks : [];
    const blocks = rawBlocks.slice(0, MAX_DIAGRAM_BLOCKS_PER_REQUEST);
    const results = {};

    for (const block of blocks) {
      const id = typeof block?.id === 'string' && block.id ? block.id.slice(0, 64) : '';
      if (!id) continue;
      const source = typeof block?.source === 'string' ? block.source : '';
      const cacheKey = createHash('sha256').update(`${theme}\0${source}`).digest('hex');
      if (diagramRenderCache.has(cacheKey)) {
        const cached = diagramRenderCache.get(cacheKey);
        diagramRenderCache.delete(cacheKey);
        diagramRenderCache.set(cacheKey, cached);
        results[id] = cached;
        continue;
      }
      const outcome = renderMermaidToSafeSvg(source, { theme });
      if (diagramRenderCache.size >= MAX_DIAGRAM_CACHE_ENTRIES) {
        const oldestKey = diagramRenderCache.keys().next().value;
        if (oldestKey !== undefined) diagramRenderCache.delete(oldestKey);
      }
      diagramRenderCache.set(cacheKey, outcome);
      results[id] = outcome;
    }

    sendJson(res, 200, { results });
    return;
  });
}
