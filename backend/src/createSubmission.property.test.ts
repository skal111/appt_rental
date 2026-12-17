import { readFileSync } from 'node:fs';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { furnitureTotal, loadConfig } from '@appart/shared';
import { mockClient } from 'aws-sdk-client-mock';
import fc from 'fast-check';
import { beforeEach, describe, it } from 'vitest';
import { createSubmission } from './createSubmission.js';

const ID = '01HZX3Y5N7Q8R9S0T1V2W3X4Y5';
const config = loadConfig(JSON.parse(readFileSync(new URL('../../config/site.json', import.meta.url), 'utf8')));
const s3 = new S3Client({
  region: 'eu-central-2',
  credentials: { accessKeyId: 'AKIAEXAMPLE', secretAccessKey: 'secret' },
});
const ddb = new DynamoDBClient({ region: 'eu-central-2' });
const ddbMock = mockClient(ddb);
const deps = {
  s3,
  ddb,
  bucket: 'bkt',
  table: 'tbl',
  config,
  now: () => new Date('2025-01-01T00:00:00Z'),
  newId: () => ID,
};

const files = [
  { docId: 'application-form', name: 'form.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'payslips', name: 'a.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'payslips', name: 'b.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'payslips', name: 'c.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'identity', name: 'id.pdf', type: 'application/pdf', size: 1000 },
  { docId: 'non-prosecution', name: 'np.pdf', type: 'application/pdf', size: 1000 },
];
const party = {
  fullName: 'Jane Doe',
  email: 'jane@example.com',
  phone: '+41 79 123 45 67',
  declaredMonthlyIncomeChf: 7000,
  files,
};

const catalogIds = config.furnitureCatalog.map((c) => c.id);
const anyPrice = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: false }),
  fc.string(),
  fc.constant(null),
  fc.constant(-1),
  fc.constant(0),
);

describe('createSubmission server-side price handling', () => {
  beforeEach(() => {
    ddbMock.reset();
    ddbMock.on(PutItemCommand).resolves({});
  });

  // Feature: apartment-lease-takeover, Property 3: Server ignores client-supplied prices
  // **Validates: Requirements 10.10, 10.8**
  it('Feature: apartment-lease-takeover, Property 3: stored prices and total come from the server catalog', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.constantFrom(...catalogIds)),
        anyPrice,
        anyPrice,
        fc.dictionary(fc.constantFrom(...catalogIds), anyPrice),
        fc.array(fc.record({ id: fc.constantFrom(...catalogIds), priceChf: anyPrice }), {
          maxLength: 5,
        }),
        async (ids, clientTotal, clientTotal2, priceMap, clientItems) => {
          ddbMock.reset();
          ddbMock.on(PutItemCommand).resolves({});
          await createSubmission(deps, {
            moveInDate: '2027-02-15',
            lang: 'en',
            parties: [party],
            furnitureIds: ids,
            totalChf: clientTotal,
            furnitureTotalChf: clientTotal2,
            furniturePrices: priceMap,
            prices: priceMap,
            furniture: { items: clientItems, totalChf: clientTotal, priceChf: clientTotal2 },
          });
          const calls = ddbMock.commandCalls(PutItemCommand);
          if (calls.length !== 1) throw new Error(`expected 1 write, got ${calls.length}`);
          const rec = unmarshall(calls[0]!.args[0].input.Item!) as {
            furniture: { items: { id: string; priceChf: number }[]; totalChf: number };
          };
          const expectedTotal = furnitureTotal(config.furnitureCatalog, ids);
          if (rec.furniture.totalChf !== expectedTotal) {
            throw new Error(`total ${rec.furniture.totalChf} !== ${expectedTotal}`);
          }
          if (rec.furniture.items.length !== ids.length) throw new Error('item count mismatch');
          rec.furniture.items.forEach((item, i) => {
            const cat = config.furnitureCatalog.find((c) => c.id === ids[i])!;
            if (item.id !== cat.id || item.priceChf !== cat.priceChf) {
              throw new Error(`item ${item.id} price ${item.priceChf} !== ${cat.priceChf}`);
            }
          });
        },
      ),
      { numRuns: 100 },
    );
  });
});
