import type { RawBodyRequest } from '@nestjs/common';
import { Controller, Headers, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ERROR_CODES } from '@relayforge/ack-api';

import type { Request } from 'express';
import { apiError } from '../common/api-error';
import { Public } from '../common/decorators/public.decorator';
import { getRequestContext } from '../common/decorators/current-principal.decorator';
import { GitHubService } from './github/github.service';
import { GithubWebhookService, type WebhookProcessResult } from './github-webhook.service';

const DELIVERY_ID_PATTERN = /^[A-Za-z0-9-]{8,128}$/;
const EVENT_PATTERN = /^[a-z_]{1,64}$/;

@Controller('integrations/github')
export class GitHubWebhookController {
  constructor(
    private readonly github: GitHubService,
    private readonly webhooks: GithubWebhookService,
  ) {}

  @Public()
  @Post('webhook')
  @HttpCode(HttpStatus.ACCEPTED)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Headers('x-github-event') eventName: string | undefined,
    @Headers('x-github-delivery') deliveryId: string | undefined,
  ): Promise<WebhookProcessResult> {
    const rawBody = req.rawBody;
    if (!Buffer.isBuffer(rawBody)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Raw request body unavailable',
      );
    }
    if (!this.github.webhookConfigured()) {
      throw apiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        ERROR_CODES.INTERNAL_ERROR,
        'GitHub webhook secret is not configured',
      );
    }
    if (!this.github.verifyWebhookSignature(rawBody, signature)) {
      throw apiError(
        HttpStatus.UNAUTHORIZED,
        ERROR_CODES.UNAUTHORIZED,
        'Invalid GitHub webhook signature',
      );
    }
    if (!eventName || !EVENT_PATTERN.test(eventName)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Missing or invalid X-GitHub-Event',
      );
    }
    if (!deliveryId || !DELIVERY_ID_PATTERN.test(deliveryId)) {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Missing or invalid X-GitHub-Delivery',
      );
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw apiError(
        HttpStatus.BAD_REQUEST,
        ERROR_CODES.VALIDATION_ERROR,
        'Webhook body must be JSON',
      );
    }
    const ctx = getRequestContext(req);
    return this.webhooks.process(eventName, deliveryId, payload, ctx.requestId);
  }
}
