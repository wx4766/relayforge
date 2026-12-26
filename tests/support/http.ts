import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

export type Api = ReturnType<typeof request>;

export const TEST_PASSWORD = 'RelayForge-Test-Pass-2026';

export function api(app: INestApplication): Api {
  return request(app.getHttpServer());
}

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  principalId: string;
}

export async function loginHuman(
  app: INestApplication,
  email: string,
  password: string = TEST_PASSWORD,
): Promise<LoginResult> {
  const response = await api(app).post('/api/v1/auth/login').send({ email, password });
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(
      `Login failed for ${email}: ${response.status} ${JSON.stringify(response.body)}`,
    );
  }
  return {
    accessToken: response.body.accessToken,
    refreshToken: response.body.refreshToken,
    principalId: response.body.principal.id,
  };
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}
