export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code?: string;
  details?: Record<string, unknown>;
}

export function buildProblemDetails(params: ProblemDetails): ProblemDetails {
  return {
    type: params.type,
    title: params.title,
    status: params.status,
    detail: params.detail,
    instance: params.instance,
    ...(params.code ? { code: params.code } : {}),
    ...(params.details ? { details: params.details } : {})
  };
}
