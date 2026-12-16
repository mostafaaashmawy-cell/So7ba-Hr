export const EMPLOYEE_DOCUMENTS_BUCKET = 'employee-documents';

/** Signed links are minted when a page actually shows the file. */
export const EMPLOYEE_DOCUMENT_URL_TTL_SECONDS = 60 * 60;

const BUCKET_PATH_MARKERS = [
  `/storage/v1/object/public/${EMPLOYEE_DOCUMENTS_BUCKET}/`,
  `/storage/v1/object/sign/${EMPLOYEE_DOCUMENTS_BUCKET}/`,
  `/storage/v1/object/authenticated/${EMPLOYEE_DOCUMENTS_BUCKET}/`,
];

function decodePath(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Object key inside employee-documents.
 * Accepts a stored path (`<tenant>/<user>/<file>`) or a legacy public/signed URL.
 * Returns null for an empty value or for a URL that is not this bucket.
 */
export function employeeDocumentObjectPath(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;

  if (!/^https?:\/\//i.test(trimmed)) {
    const path = decodePath(trimmed.replace(/^\/+/, ''));
    return path.length > 0 ? path : null;
  }

  try {
    const url = new URL(trimmed);
    for (const marker of BUCKET_PATH_MARKERS) {
      const index = url.pathname.indexOf(marker);
      if (index >= 0) {
        const path = decodePath(url.pathname.slice(index + marker.length));
        return path.length > 0 ? path : null;
      }
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Value to persist. Storage objects are stored as the object path.
 * A URL outside this bucket (a logo hosted elsewhere) is kept as-is.
 */
export function canonicalEmployeeDocumentRef(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;
  return employeeDocumentObjectPath(trimmed) ?? trimmed;
}

type SignedUrlClient = {
  storage: {
    from: (bucket: string) => {
      createSignedUrl: (
        path: string,
        expiresIn: number
      ) => Promise<{
        data: { signedUrl: string } | null;
        error: { message: string } | null;
      }>;
    };
  };
};

/**
 * URL that can be used in img/href right now.
 * External URLs pass through. Bucket objects get a one-hour signed URL.
 * Returns null when the object is missing or the caller cannot read it.
 */
export async function resolveEmployeeDocumentUrl(
  supabase: SignedUrlClient,
  stored: string | null | undefined,
  expiresIn: number = EMPLOYEE_DOCUMENT_URL_TTL_SECONDS
): Promise<string | null> {
  if (!stored?.trim()) return null;

  const path = employeeDocumentObjectPath(stored);
  if (!path) {
    return /^https?:\/\//i.test(stored.trim()) ? stored.trim() : null;
  }

  // Legacy root-level objects in `employee-documents` (without a `<tenant_id>/...` folder)
  // can never satisfy the tenant-folder RLS policies. Skip `createSignedUrl` to avoid
  // futile 400 requests and console noise.
  if (!path.includes('/')) {
    return null;
  }

  const { data, error } = await supabase.storage
    .from(EMPLOYEE_DOCUMENTS_BUCKET)
    .createSignedUrl(path, expiresIn);

  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}
