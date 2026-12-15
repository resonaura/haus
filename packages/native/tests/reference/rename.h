/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

/* Gives the C11 reference scheduler its own symbols so the differential test links both. */

#pragma once

#define haus_net_scheduler_init ref_net_scheduler_init
#define haus_net_scheduler_set_wan ref_net_scheduler_set_wan
#define haus_net_scheduler_set_degrade ref_net_scheduler_set_degrade
#define haus_net_scheduler_enqueue ref_net_scheduler_enqueue
#define haus_net_scheduler_pump ref_net_scheduler_pump
#define haus_poll_register ref_poll_register
#define haus_poll_notify_command ref_poll_notify_command
#define haus_poll_notify_ui ref_poll_notify_ui
#define haus_poll_set_push_health ref_poll_set_push_health
#define haus_poll_record_result ref_poll_record_result
#define haus_poll_collect_due ref_poll_collect_due
