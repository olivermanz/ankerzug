export const SESSION_PDF_ORIENTATIONS = ['portrait', 'landscape'] as const;
export type SessionPdfOrientation = (typeof SESSION_PDF_ORIENTATIONS)[number];
