/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Module } from '@nestjs/common';
import { AssistController } from './assist.controller.js';
import { AssistService } from './assist.service.js';

@Module({
  controllers: [AssistController],
  providers: [AssistService],
  exports: [AssistService],
})
export class AssistModule {}
