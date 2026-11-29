import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from './../src/app.module';
import { configureHttpApp } from './../src/http-setup';

describe('App HTTP behavior (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    configureHttpApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('returns the expected JSON 404 for the unregistered root route', async () => {
    await request(app.getHttpServer())
      .get('/')
      .set('Origin', 'https://demo.example')
      .expect('Access-Control-Allow-Origin', '*')
      .expect(404)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          statusCode: 404,
          path: '/',
          message: 'Cannot GET /',
        });
        expect(body.timestamp).toEqual(expect.any(String));
      });
  });

  it('preserves the retired fetch route 410 JSON response and CORS', async () => {
    await request(app.getHttpServer())
      .get('/fetch-html?url=https%3A%2F%2Fexample.com%2Fticket')
      .set('Origin', 'https://demo.example')
      .expect('Access-Control-Allow-Origin', '*')
      .expect(410)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          statusCode: 410,
          path: '/fetch-html?url=https%3A%2F%2Fexample.com%2Fticket',
          message: 'This feature is deprecated',
        });
        expect(body.timestamp).toEqual(expect.any(String));
      });
  });
});
