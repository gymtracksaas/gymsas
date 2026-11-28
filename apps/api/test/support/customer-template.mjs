import { seedCustomerScopeFixture } from './customer-test-fixtures.ts';
import { customerAdmin, customerTemplateEndpoint, prepareCustomerDatabase } from './isolated-customer-db.ts';

const template = customerTemplateEndpoint();
if (!template) throw new Error('Missing isolated customer template configuration');
const control = customerAdmin(template.socket, template.port);
try {
  switch (process.argv[2]) {
    case 'build': {
      await control`CREATE DATABASE ${control(template.name)} TEMPLATE template0`;
      const admin = customerAdmin(template.socket, template.port, template.name);
      try {
        await prepareCustomerDatabase(admin);
        await seedCustomerScopeFixture(admin);
      } finally {
        await admin.end({ timeout: 5 });
      }
      await control`ALTER DATABASE ${control(template.name)} WITH IS_TEMPLATE true ALLOW_CONNECTIONS false`;
      break;
    }
    case 'verify': {
      const [database] = await control`SELECT datistemplate, datallowconn FROM pg_database WHERE datname = ${template.name}`;
      if (!database?.datistemplate || database.datallowconn) throw new Error('Customer template is missing or open to connections');
      const clones = await control`SELECT datname FROM pg_database WHERE starts_with(datname, 'gymtrack_test_')`;
      if (clones.length) throw new Error(`${clones.length} isolated customer databases were not dropped`);
      break;
    }
    default:
      throw new Error('Expected build or verify');
  }
} finally {
  await control.end({ timeout: 5 });
}
