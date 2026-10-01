import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  DatabaseService,
} from '../database/database.service.js';

import {
  safeDatabaseError,
  uuidInput,
} from '../metadata/input.js';

import {
  OrganizationsRepository,
} from '../organizations/organizations.repository.js';

import {
  parseCreateSite,
} from './dto/create-site.dto.js';

import {
  parseUpdateSite,
} from './dto/update-site.dto.js';

import {
  SitesRepository,
} from './sites.repository.js';

@Injectable()
export class SitesService {
  constructor(
    private readonly database:
      DatabaseService,

    private readonly organizations:
      OrganizationsRepository,

    private readonly sites:
      SitesRepository,
  ) {}

  async create(
    userId: string,
    organizationId: string,
    body: unknown,
  ) {
    uuidInput(
      organizationId,
    );

    const input =
      parseCreateSite(body);

    try {
      return await this.database
        .withIdentityWrite(
          userId,
          async (tx) => {
            const organization =
              await this.organizations
                .findById(
                  tx,
                  organizationId,
                );

            if (!organization) {
              throw new NotFoundException(
                'Organization not found',
              );
            }

            return this.sites.create(
              tx,
              {
                organizationId,

                name:
                  input.name,

                timezone:
                  input.timezone ??
                  organization.timezone,
              },
            );
          },
        );
    } catch (error) {
      safeDatabaseError(error);
    }
  }

  async findAll(
    userId: string,
    organizationId: string,
  ) {
    uuidInput(
      organizationId,
    );

    try {
      return await this.database
        .withIdentity(
          userId,
          async (tx) => {
            const organization =
              await this.organizations
                .findById(
                  tx,
                  organizationId,
                );

            if (!organization) {
              throw new NotFoundException(
                'Organization not found',
              );
            }

            return this.sites
              .findAllByOrganization(
                tx,
                organizationId,
              );
          },
        );
    } catch (error) {
      safeDatabaseError(error);
    }
  }

  async findById(
    userId: string,
    organizationId: string,
    siteId: string,
  ) {
    uuidInput(
      organizationId,
    );

    uuidInput(
      siteId,
    );

    try {
      return await this.database
        .withIdentity(
          userId,
          async (tx) => {
            const organization =
              await this.organizations
                .findById(
                  tx,
                  organizationId,
                );

            if (!organization) {
              throw new NotFoundException(
                'Organization not found',
              );
            }

            const site =
              await this.sites
                .findById(
                  tx,
                  organizationId,
                  siteId,
                );

            if (!site) {
              throw new NotFoundException(
                'Site not found',
              );
            }

            return site;
          },
        );
    } catch (error) {
      safeDatabaseError(error);
    }
  }

  async update(
    userId: string,
    organizationId: string,
    siteId: string,
    body: unknown,
  ) {
    uuidInput(
      organizationId,
    );

    uuidInput(
      siteId,
    );

    const input =
      parseUpdateSite(body);

    try {
      return await this.database
        .withIdentityWrite(
          userId,
          async (tx) => {
            const organization =
              await this.organizations
                .findById(
                  tx,
                  organizationId,
                );

            if (!organization) {
              throw new NotFoundException(
                'Organization not found',
              );
            }

            const site =
              await this.sites
                .update(
                  tx,
                  organizationId,
                  siteId,
                  input,
                );

            if (!site) {
              throw new NotFoundException(
                'Site not found',
              );
            }

            return site;
          },
        );
    } catch (error) {
      safeDatabaseError(error);
    }
  }
}