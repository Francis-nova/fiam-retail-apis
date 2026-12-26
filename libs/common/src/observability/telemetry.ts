// Sends traces, metrics and logs to an OpenTelemetry backend when
// OTEL_EXPORTER_OTLP_ENDPOINT is set; otherwise does nothing at all.
//
// Must be the FIRST import of each main.ts: libraries are instrumented as they
// are loaded, so anything imported earlier is invisible. For the same reason
// this file is not exported from the @app/common index, and must not import
// anything that loads Nest, express, pg or pino. The variables have to be real
// environment variables: .env files are read later, by ConfigModule.
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { AmqplibInstrumentation } from '@opentelemetry/instrumentation-amqplib';
import {
  ExpressInstrumentation,
  ExpressLayerType,
} from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { telemetryEnabled } from './telemetry-enabled';
import { ScrubLogProcessor, ScrubSpanProcessor } from './telemetry-scrub';

// The standard variables, for backends that only store logs.
const off = (signal: 'TRACES' | 'METRICS') =>
  process.env[`OTEL_${signal}_EXPORTER`] === 'none';

if (telemetryEnabled()) {
  // No SIGTERM hook on purpose: one would either end the process mid-payment
  // or stop it ending. Batches go out every few seconds anyway.
  new NodeSDK({
    // Scrubbers come first: processors run in order on the same object.
    // Traces run even when not exported: they give every log line a trace_id
    // that follows the request across HTTP calls and queues.
    spanProcessors: [
      new ScrubSpanProcessor(),
      ...(off('TRACES')
        ? []
        : [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })]),
    ],
    logRecordProcessors: [
      new ScrubLogProcessor(),
      new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() }),
    ],
    metricReaders: off('METRICS')
      ? []
      : [
          new PeriodicExportingMetricReader({
            exporter: new OTLPMetricExporter(),
          }),
        ],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) =>
          req.url?.startsWith('/health') ?? false,
      }),
      new ExpressInstrumentation({
        ignoreLayersType: [ExpressLayerType.MIDDLEWARE],
      }),
      // Query text only; parameter values are never collected.
      new PgInstrumentation({
        requireParentSpan: true,
        ignoreConnectSpans: true,
      }),
      new UndiciInstrumentation(),
      new AmqplibInstrumentation(),
      new PinoInstrumentation(),
    ],
  }).start();
}
