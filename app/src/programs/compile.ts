// Compile a program's JSX/TypeScript to plain ES modules (sucrase, loaded on demand).
// Imports stay as they are: the program page's import map resolves "react", "d3", …

export interface CompileResult {
  code?: string;
  error?: { message: string; line?: number; column?: number };
}

export async function compileProgram(source: string): Promise<CompileResult> {
  const { transform } = await import('sucrase');
  try {
    const out = transform(source, {
      transforms: ['jsx', 'typescript'],
      jsxRuntime: 'automatic',
      production: true,
      filePath: 'program.tsx',
      disableESTransforms: true,
    });
    return { code: out.code };
  } catch (e) {
    const err = e as Error & { loc?: { line: number; column: number } };
    return { error: { message: err.message.replace(/\s*\(\d+:\d+\)$/, ''), line: err.loc?.line, column: err.loc?.column } };
  }
}

/** Libraries a program can import. */
export const PROGRAM_LIBRARIES = ['react', 'react-dom/client', 'tesellia', 'd3', 'three', 'three/addons/controls/OrbitControls.js', 'chart.js/auto', 'mathjs', 'matter-js', 'katex'];
