#!/usr/bin/env -S node
import type {
  Contract as End,
  Contract as Start,
} from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract';
import endContract from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract.json' with { type: 'json' };
import startContract from '../../snapshots/f811c80b87d76954ed7daa14da02621db1d4cdb9bc290bcb17c2ff4d6ca18fe1/contract.json' with { type: 'json' };
import { Migration, MigrationCLI } from '@prisma/orm-postgres/migration';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';

const { sql: db, contract } = postgres({ contract: contractFromJson<End>(endContract) });

// The agent's MCP client was `crm-agent`. The API registers `comp-agent` at startup and the agent
// signs in again without a prompt, so the old client and everything it holds go.
const OLD_CLIENT = 'crm-agent';

export default class M extends Migration<Start, End> {
  override readonly startContractJson = startContract;
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.dataTransform(contract, 'remove-crm-agent-client', {
        invariantId: 'rename-comp',
        check: () =>
          db.public.oauthClient
            .select('id')
            .where((f, fns) => fns.eq(f.clientId, OLD_CLIENT))
            .limit(1),
        run: [
          () => db.public.oauthAccessToken.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () => db.public.oauthRefreshToken.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () => db.public.oauthConsent.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () =>
            db.public.oauthClientResource.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
          () => db.public.oauthClient.delete().where((f, fns) => fns.eq(f.clientId, OLD_CLIENT)),
        ],
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
