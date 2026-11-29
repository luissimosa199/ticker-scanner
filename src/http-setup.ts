import { INestApplication } from '@nestjs/common';
import { AllExceptionsFilter } from './global/filters/all-exceptions.filter';

export function configureHttpApp(app: INestApplication): void {
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableCors();
}
