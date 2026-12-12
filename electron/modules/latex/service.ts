import { execFile } from 'node:child_process';
import { writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

export interface LatexCompilationResult {
  success: boolean;
  pdfPath: string | null;
  log: string;
  errors: Array<{ line: number; message: string }>;
  warnings: Array<{ line: number; message: string }>;
}

const TEMPLATES: Record<string, string> = {
  article: `\\documentclass{article}
\\usepackage[utf8]{inputenc}
\\usepackage{amsmath}
\\usepackage{amssymb}
\\begin{document}
\\title{Untitled Article}
\\maketitle
\\section{Introduction}
Your content here.
\\end{document}`,
  beamer: `\\documentclass{beamer}
\\usetheme{default}
\\begin{document}
\\begin{frame}
\\frametitle{Title}
Content here.
\\end{frame}
\\end{document}`,
  presentation: `\\documentclass[aspectratio=169]{beamer}
\\usetheme{Madrid}
\\begin{document}
\\begin{frame}
\\frametitle{Slide Title}
Content here.
\\end{frame}
\\end{document}`,
};

function parseLatexLog(log: string): {
  errors: Array<{ line: number; message: string }>;
  warnings: Array<{ line: number; message: string }>;
} {
  const errors: Array<{ line: number; message: string }> = [];
  const warnings: Array<{ line: number; message: string }> = [];

  const errorRegex = /^! (.+?)$/gm;
  let match: RegExpExecArray | null;
  while ((match = errorRegex.exec(log)) !== null) {
    const lineMatch = /^l\.(\d+)/m.exec(log.slice(match.index));
    errors.push({
      line: lineMatch ? parseInt(lineMatch[1], 10) : 0,
      message: match[1],
    });
  }

  const warningRegex = /Warning(?:--.*)?:\s+(.+?)$/gm;
  while ((match = warningRegex.exec(log)) !== null) {
    const lineMatch = /line (\d+)/.exec(match[1]);
    warnings.push({
      line: lineMatch ? parseInt(lineMatch[1], 10) : 0,
      message: match[1],
    });
  }

  return { errors, warnings };
}

export async function compileLatex(
  source: string,
  outputDir?: string
): Promise<LatexCompilationResult> {
  const id = randomUUID();
  const workDir = outputDir ?? join(tmpdir(), `new-cc-latex-${id}`);

  try {
    await mkdir(workDir, { recursive: true });
    const texPath = join(workDir, 'input.tex');
    await writeFile(texPath, source, 'utf-8');

    const engine = await detectEngine();
    const args =
      engine === 'tectonic'
        ? [texPath]
        : ['-interaction=nonstopmode', '-halt-on-error', '-output-directory', workDir, texPath];

    const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      execFile(
        engine,
        args,
        { timeout: 60000, maxBuffer: 10 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error && !stdout && !stderr) {
            reject(error);
            return;
          }
          resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
        }
      );
    });

    const log = result.stdout + result.stderr;
    const { errors, warnings } = parseLatexLog(log);
    const pdfPath = join(workDir, 'input.pdf');

    return {
      success: errors.length === 0,
      pdfPath: errors.length === 0 ? pdfPath : null,
      log,
      errors,
      warnings,
    };
  } catch (error) {
    return {
      success: false,
      pdfPath: null,
      log: error instanceof Error ? error.message : String(error),
      errors: [{ line: 0, message: error instanceof Error ? error.message : String(error) }],
      warnings: [],
    };
  }
}

async function detectEngine(): Promise<string> {
  return new Promise((resolve) => {
    execFile('tectonic', ['--version'], { timeout: 5000 }, (err) => {
      if (!err) {
        resolve('tectonic');
        return;
      }
      execFile('pdflatex', ['--version'], { timeout: 5000 }, (err2) => {
        if (!err2) {
          resolve('pdflatex');
          return;
        }
        resolve('tectonic');
      });
    });
  });
}

export async function isTectonicAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('tectonic', ['--version'], { timeout: 5000 }, (err) => {
      if (!err) {
        resolve(true);
        return;
      }
      execFile('pdflatex', ['--version'], { timeout: 5000 }, (err2) => {
        resolve(!err2);
      });
    });
  });
}

export async function installTectonic(): Promise<boolean> {
  return false;
}

export async function getLatexTemplate(name: string): Promise<string> {
  return TEMPLATES[name] ?? TEMPLATES.article;
}

export async function cleanupLatexWorkDir(workDir: string): Promise<void> {
  try {
    await rm(workDir, { recursive: true, force: true });
  } catch {
    /* ignore cleanup errors */
  }
}
