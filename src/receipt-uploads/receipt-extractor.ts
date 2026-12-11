import { prepareImage } from './document-image';
import type {
  ChatCompletionUsage,
  InferenceProvider,
} from './inference-provider';
import {
  normalizeReceipt,
  receiptFormat,
  receiptOcrPrompt,
  receiptPrompt,
  type Receipt,
} from './receipt-normalization';

export type ExtractionMode = 'two-pass' | 'single-pass';

export type ExtractReceiptInput = {
  mediaType: string;
  body: Buffer;
  page?: number;
  ocrModel: string;
  structuringModel?: string;
  mode?: ExtractionMode;
  skipPrepare?: boolean;
};

export type ReceiptExtractionResult = {
  receipt: Receipt;
  transcript: string;
  ocrModel: string;
  structuringModel: string;
  mode: ExtractionMode;
  provider: string;
  usage: ChatCompletionUsage;
  latencyMs: number;
};

function parseStructuredJson(raw: string): unknown {
  const trimmed = raw.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(unfenced);
}

export async function extractReceipt(
  provider: InferenceProvider,
  input: ExtractReceiptInput,
): Promise<ReceiptExtractionResult> {
  const mode: ExtractionMode = input.mode ?? 'two-pass';
  const structuringModel = input.structuringModel ?? input.ocrModel;
  const base64Image = input.skipPrepare
    ? input.body.toString('base64')
    : await prepareImage(input.mediaType, input.body, input.page ?? 1);
  const imageDataUrl = `data:image/jpeg;base64,${base64Image}`;

  if (mode === 'single-pass') {
    const reply = await provider.chatCompletion({
      model: input.ocrModel,
      temperature: 0,
      maxTokens: 4096,
      messages: [
        { role: 'system', content: receiptPrompt },
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Extract all receipt fields, items, and discounts from this Spanish receipt image into the JSON schema.',
            },
            { type: 'image_url', image_url: { url: imageDataUrl } },
          ],
        },
      ],
      responseFormat: {
        type: 'json_schema',
        json_schema: {
          name: 'receipt_extraction',
          strict: true,
          schema: receiptFormat,
        },
      },
    });
    if (!reply.content.trim() || reply.finishReason === 'length') {
      throw new Error('The model returned an incomplete or invalid result.');
    }
    const receipt = normalizeReceipt(parseStructuredJson(reply.content), '');
    return {
      receipt,
      transcript: '',
      ocrModel: reply.model,
      structuringModel: reply.model,
      mode,
      provider: provider.name,
      usage: reply.usage,
      latencyMs: reply.latencyMs,
    };
  }

  const ocrPrompt = input.ocrModel.startsWith('glm-ocr')
    ? 'Text Recognition:'
    : receiptOcrPrompt;

  const ocr = await provider.chatCompletion({
    model: input.ocrModel,
    temperature: 0,
    maxTokens: 4096,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: ocrPrompt },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ],
      },
    ],
  });

  const transcript = ocr.content.trim();
  if (!transcript || ocr.finishReason === 'length') {
    throw new Error('The model returned an incomplete OCR transcription.');
  }

  const structured = await provider.chatCompletion({
    model: structuringModel,
    temperature: 0,
    maxTokens: 4096,
    messages: [
      { role: 'system', content: receiptPrompt },
      { role: 'user', content: transcript },
    ],
    responseFormat: {
      type: 'json_schema',
      json_schema: {
        name: 'receipt_extraction',
        strict: true,
        schema: receiptFormat,
      },
    },
  });

  if (!structured.content.trim() || structured.finishReason === 'length') {
    throw new Error('The model returned an incomplete structured receipt.');
  }

  const receipt = normalizeReceipt(
    parseStructuredJson(structured.content),
    transcript,
  );

  return {
    receipt,
    transcript,
    ocrModel: ocr.model,
    structuringModel: structured.model,
    mode,
    provider: provider.name,
    usage: {
      promptTokens: ocr.usage.promptTokens + structured.usage.promptTokens,
      completionTokens:
        ocr.usage.completionTokens + structured.usage.completionTokens,
      totalTokens: ocr.usage.totalTokens + structured.usage.totalTokens,
    },
    latencyMs: ocr.latencyMs + structured.latencyMs,
  };
}
