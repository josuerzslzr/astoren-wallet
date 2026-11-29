import { Module } from "@nestjs/common";
import { DepositsModule } from "./deposits/deposits.module.js";
import { ExchangeModule } from "./exchange/exchange.module.js";
import { HistoryModule } from "./history/history.module.js";
import { IdentityModule } from "./identity/identity.module.js";
import { LedgerModule } from "./ledger/ledger.module.js";
import { NotificationsModule } from "./notifications/notifications.module.js";
import { PartnersModule } from "./partners/partners.module.js";
import { PlatformConfigModule } from "./platform/config.module.js";
import { PlatformModule } from "./platform/platform.module.js";
import { TransfersModule } from "./transfers/transfers.module.js";
import { WithdrawalsModule } from "./withdrawals/withdrawals.module.js";

/** The ten AD-3 modules, registered by both composition roots. */
export const WALLET_MODULES = [
  IdentityModule,
  LedgerModule,
  ExchangeModule,
  DepositsModule,
  WithdrawalsModule,
  TransfersModule,
  NotificationsModule,
  HistoryModule,
  PartnersModule,
  PlatformModule,
];

/**
 * Composition root of the api runnable (`main.ts`). The validation pipe, the
 * success interceptor and the exception filter are registered globally by
 * `PlatformModule`.
 */
@Module({
  imports: [PlatformConfigModule.forApi(), ...WALLET_MODULES],
})
export class AppModule {}
