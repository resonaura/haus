# foxyir

ESPHome firmware for the Haus IR node: an ESP32 with a demodulating IR receiver (VS1838B/TSOP style).
Haus recognises it by its `haus.foxyir` project name and unlocks the **Remotes** screen.

| File                   | Purpose                                                           |
| ---------------------- | ----------------------------------------------------------------- |
| `foxyir.yaml`          | Receive-only node (sensor `OUT` on `GPIO32`).                     |
| `foxyir-tx.yaml`       | Same node plus an IR LED on `GPIO33` and an `IR Transmit` entity. |
| `transmitter.yaml`     | Package used by `foxyir-tx.yaml`.                                 |
| `secrets.example.yaml` | Template for the untracked `secrets.yaml`.                        |

## Build and flash

```sh
cp secrets.example.yaml secrets.yaml   # fill in Wi-Fi; generate api_key / passwords
esphome run foxyir.yaml --device /dev/cu.usbserial-0001
```

`foxyir.yaml` and `foxyir-tx.yaml` share the build directory: run `esphome clean <file>` when
switching between them. Change `board`, `rx_pin` and `tx_pin` under `substitutions` for other hardware.
`secrets.yaml` is git-ignored; never commit it.

## Entities

- `sensor.foxyir_ir_received` (text sensor): `{"seq":12,"code":"nec:0x4:0x8"}`. `seq` grows on every
  reception so a repeated key still produces a state change. Codes are `protocol:0xADDRESS:0xCOMMAND`;
  data-only protocols (samsung, sony, lg) report the bit count as the address and the data as the
  command. Supported: nec, samsung, sony, lg, panasonic, rc5, rc6, jvc.
- `text.foxyir_ir_transmit` (tx build only): set to a code string via `text.set_value` to emit it. The
  node mutes its own receiver for 400 ms while transmitting, so a Haus key never re-triggers itself.

## Notes

- ESPHome's NEC decoder ignores NEC repeat frames, so a held NEC key produces one reception.
  Other remotes send a different code while held; Haus stores several codes per key and treats
  frames of one hold as a single press.
