/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { Module } from '@nestjs/common';
import { WristController } from './wrist.controller.js';
import { WristService } from './wrist.service.js';

@Module({ controllers: [WristController], providers: [WristService] })
export class WristModule {}
