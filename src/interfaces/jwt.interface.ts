export interface IJwtPayload {
  id: string;
  iat?: number;
  exp?: number;
}

export interface IRefreshTokenPayload {
  id: string;
  jti?: string;
  exp?: number;
}
