import { logDiagnostic } from './logger';

export class AppError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

export function toPublicError(error: unknown): { code: string; message: string } {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message };
  }

  console.error('[Unhandled application error]', error);
  logDiagnostic('ERROR', 'app', 'Unhandled application error', error);
  return {
    code: 'INTERNAL_ERROR',
    message: 'Something went wrong. Your data was not changed. Please try again.',
  };
}
