/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/ankyra.json`.
 */
export type Ankyra = {
  "address": "3HD663MANUAjLhyyrQ2katAk8sb6aVuPVP9amYKq5XAF",
  "metadata": {
    "name": "ankyra",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Ankyra: perps with protection in one margin account (CoinGecko push oracle prototype)"
  },
  "instructions": [
    {
      "name": "cancelAll",
      "discriminator": [
        98,
        191,
        75,
        220,
        115,
        40,
        71,
        237
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "cancelOrder",
      "discriminator": [
        95,
        129,
        237,
        240,
        8,
        49,
        223,
        132
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "orderId",
          "type": "u64"
        },
        {
          "name": "clientOrderId",
          "type": "u64"
        }
      ]
    },
    {
      "name": "cancelUnbacked",
      "docs": [
        "Permissionless: cancel the resting orders (on one market) of an account that fails the",
        "initial check with its orders counted."
      ],
      "discriminator": [
        234,
        237,
        49,
        216,
        181,
        186,
        203,
        49
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "target",
          "writable": true
        },
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "claim",
      "docs": [
        "Permissionless crank: pay out a settled leg."
      ],
      "discriminator": [
        62,
        198,
        214,
        193,
        213,
        159,
        108,
        210
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "user",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeMarket",
      "docs": [
        "Keeper: close a settled outcome market with no holders; rent to `rent_receiver`."
      ],
      "discriminator": [
        88,
        154,
        248,
        186,
        48,
        14,
        123,
        244
      ],
      "accounts": [
        {
          "name": "keeper",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "rentReceiver",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "crankFunding",
      "discriminator": [
        83,
        30,
        120,
        80,
        177,
        60,
        27,
        119
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "oracle"
        }
      ],
      "args": []
    },
    {
      "name": "deposit",
      "discriminator": [
        242,
        35,
        198,
        137,
        82,
        225,
        242,
        182
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "ownerUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amountE6",
          "type": "u64"
        }
      ]
    },
    {
      "name": "faucet",
      "docs": [
        "DEVNET ONLY: mint mock USDC (≤ 10_000 per call) to the owner's ATA."
      ],
      "discriminator": [
        0,
        98,
        59,
        30,
        144,
        142,
        113,
        12
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true
        },
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  117,
                  115,
                  100,
                  99,
                  95,
                  109,
                  105,
                  110,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "ownerUsdc",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "const",
                "value": [
                  6,
                  221,
                  246,
                  225,
                  215,
                  101,
                  161,
                  147,
                  217,
                  203,
                  225,
                  70,
                  206,
                  235,
                  121,
                  172,
                  28,
                  180,
                  133,
                  237,
                  95,
                  91,
                  55,
                  145,
                  58,
                  140,
                  245,
                  133,
                  126,
                  255,
                  0,
                  169
                ]
              },
              {
                "kind": "account",
                "path": "usdcMint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "amountE6",
          "type": "u64"
        }
      ]
    },
    {
      "name": "fundInsurance",
      "docs": [
        "Anyone: add USDC to the insurance fund."
      ],
      "discriminator": [
        58,
        216,
        37,
        162,
        201,
        50,
        20,
        66
      ],
      "accounts": [
        {
          "name": "funder",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "funderUsdc",
          "writable": true
        },
        {
          "name": "insurance",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  115,
                  117,
                  114,
                  97,
                  110,
                  99,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amountE6",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initConfig",
      "docs": [
        "Create Config, the mock USDC mint (devnet), the vault and the insurance fund."
      ],
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true
        },
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "docs": [
            "Mock USDC (devnet). Mint authority = Config PDA."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  117,
                  115,
                  100,
                  99,
                  95,
                  109,
                  105,
                  110,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "insurance",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  115,
                  117,
                  114,
                  97,
                  110,
                  99,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "initConfigArgs"
            }
          }
        }
      ]
    },
    {
      "name": "initMarket",
      "docs": [
        "Keeper: create a perp (side 0) or outcome (side 1 above / 2 below) market."
      ],
      "discriminator": [
        33,
        253,
        15,
        116,
        89,
        25,
        127,
        236
      ],
      "accounts": [
        {
          "name": "keeper",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "initMarketArgs"
            }
          }
        }
      ]
    },
    {
      "name": "initOracle",
      "docs": [
        "Admin: create an asset's PriceOracle PDA with its first price."
      ],
      "discriminator": [
        78,
        100,
        33,
        183,
        96,
        207,
        60,
        91
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "oracle",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "asset",
          "type": "u8"
        },
        {
          "name": "priceE6",
          "type": "u64"
        },
        {
          "name": "publishTime",
          "type": "i64"
        }
      ]
    },
    {
      "name": "initUser",
      "discriminator": [
        14,
        51,
        68,
        159,
        237,
        78,
        158,
        102
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true
        },
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "user",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  117,
                  115,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "owner"
              },
              {
                "kind": "arg",
                "path": "subId"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "subId",
          "type": "u16"
        }
      ]
    },
    {
      "name": "liquidate",
      "discriminator": [
        223,
        179,
        226,
        125,
        48,
        46,
        39,
        74
      ],
      "accounts": [
        {
          "name": "liquidatorOwner",
          "docs": [
            "Owner of the liquidator sub-account."
          ],
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "liquidator",
          "writable": true
        },
        {
          "name": "target",
          "writable": true
        },
        {
          "name": "perpMarket",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "maxLots",
          "type": "u64"
        }
      ]
    },
    {
      "name": "pauseMarket",
      "docs": [
        "Admin: pause a market, only if its oracle has been stale > 30 min."
      ],
      "discriminator": [
        216,
        238,
        4,
        164,
        65,
        11,
        162,
        91
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "oracle"
        }
      ],
      "args": []
    },
    {
      "name": "placeOrder",
      "discriminator": [
        51,
        194,
        155,
        175,
        109,
        130,
        96,
        106
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "orderArgs"
            }
          }
        }
      ]
    },
    {
      "name": "placeOrders",
      "discriminator": [
        60,
        63,
        50,
        123,
        12,
        197,
        60,
        190
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "orders",
          "type": {
            "vec": {
              "defined": {
                "name": "orderArgs"
              }
            }
          }
        }
      ]
    },
    {
      "name": "placeOrdersWithExpiry",
      "docs": [
        "v0.5: like place_orders, with a time in force for the whole batch (see trade.rs)."
      ],
      "discriminator": [
        143,
        42,
        200,
        234,
        206,
        31,
        107,
        54
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "orders",
          "type": {
            "vec": {
              "defined": {
                "name": "orderArgs"
              }
            }
          }
        },
        {
          "name": "expiresAt",
          "type": "i64"
        }
      ]
    },
    {
      "name": "placeProtected",
      "docs": [
        "Atomic perp + protection in one instruction and one margin check."
      ],
      "discriminator": [
        19,
        143,
        58,
        25,
        202,
        139,
        132,
        98
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "perpMarket",
          "writable": true
        },
        {
          "name": "outcomeMarket",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "perp",
          "type": {
            "defined": {
              "name": "orderArgs"
            }
          }
        },
        {
          "name": "outcome",
          "type": {
            "defined": {
              "name": "orderArgs"
            }
          }
        }
      ]
    },
    {
      "name": "placeProtectedWithExpiry",
      "docs": [
        "As place_protected, both orders refused if the transaction lands at or after `expires_at` (the protection is",
        "still fill-or-kill)."
      ],
      "discriminator": [
        64,
        247,
        182,
        81,
        175,
        137,
        36,
        249
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "perpMarket",
          "writable": true
        },
        {
          "name": "outcomeMarket",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "perp",
          "type": {
            "defined": {
              "name": "orderArgs"
            }
          }
        },
        {
          "name": "outcome",
          "type": {
            "defined": {
              "name": "orderArgs"
            }
          }
        },
        {
          "name": "expiresAt",
          "type": "i64"
        }
      ]
    },
    {
      "name": "pruneExpired",
      "docs": [
        "v0.5, permissionless: cancel expired orders whose owners are passed in remaining_accounts."
      ],
      "discriminator": [
        71,
        179,
        7,
        112,
        97,
        80,
        32,
        177
      ],
      "accounts": [
        {
          "name": "market",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "pushPrice",
      "docs": [
        "Oracle authority: push a price (guards: monotonic time, not in the future, positive, bounded jump)."
      ],
      "discriminator": [
        113,
        238,
        232,
        235,
        60,
        71,
        127,
        203
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "oracle",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "asset",
          "type": "u8"
        },
        {
          "name": "priceE6",
          "type": "u64"
        },
        {
          "name": "publishTime",
          "type": "i64"
        }
      ]
    },
    {
      "name": "resolveBankruptcy",
      "docs": [
        "Permissionless bad-debt waterfall for a flat, cash-short account."
      ],
      "discriminator": [
        82,
        253,
        187,
        29,
        102,
        19,
        35,
        248
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "target",
          "writable": true
        },
        {
          "name": "solPerpMarket",
          "writable": true
        },
        {
          "name": "btcPerpMarket",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "insurance",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  115,
                  117,
                  114,
                  97,
                  110,
                  99,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "resumeMarket",
      "discriminator": [
        198,
        120,
        104,
        87,
        44,
        103,
        108,
        143
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "oracle"
        }
      ],
      "args": []
    },
    {
      "name": "rollProtection",
      "docs": [
        "Keeper: roll expiring protection for opted-in legs (within the user's max premium)."
      ],
      "discriminator": [
        223,
        243,
        153,
        67,
        236,
        67,
        87,
        132
      ],
      "accounts": [
        {
          "name": "keeper",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "oldMarket",
          "writable": true
        },
        {
          "name": "newMarket",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "rollArgs"
            }
          }
        }
      ]
    },
    {
      "name": "setAsset",
      "docs": [
        "Configure an asset (oracle, risk params). Builds the scenario grid on-chain."
      ],
      "discriminator": [
        243,
        216,
        48,
        30,
        63,
        58,
        91,
        239
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "oracle"
        }
      ],
      "args": [
        {
          "name": "assetId",
          "type": "u8"
        },
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "assetParams"
            }
          }
        }
      ]
    },
    {
      "name": "setAutoRoll",
      "discriminator": [
        220,
        137,
        87,
        8,
        4,
        165,
        62,
        130
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "market",
          "docs": [
            "The outcome market of the leg to auto-roll."
          ]
        }
      ],
      "args": [
        {
          "name": "maxPremiumE6",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setKeeper",
      "docs": [
        "Admin: rotate the keeper (market lifecycle + vol authority)."
      ],
      "discriminator": [
        102,
        94,
        23,
        78,
        157,
        222,
        243,
        214
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "keeper",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setOracleParams",
      "docs": [
        "Admin: the oracle authority, the per-push jump cap and the allowed clock skew."
      ],
      "discriminator": [
        32,
        185,
        197,
        232,
        107,
        1,
        38,
        87
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "authority",
          "type": "pubkey"
        },
        {
          "name": "maxJumpBps",
          "type": "u16"
        },
        {
          "name": "maxFutureSkewSec",
          "type": "u16"
        }
      ]
    },
    {
      "name": "setSigma",
      "docs": [
        "Keeper: update an asset's σ (annualised, bps)."
      ],
      "discriminator": [
        82,
        201,
        105,
        215,
        184,
        234,
        213,
        6
      ],
      "accounts": [
        {
          "name": "keeper",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "assetId",
          "type": "u8"
        },
        {
          "name": "sigmaBps",
          "type": "u32"
        }
      ]
    },
    {
      "name": "settleOutcome",
      "docs": [
        "Permissionless: settle from the asset's oracle with the first push whose publish_time >= T (from its ring)."
      ],
      "discriminator": [
        204,
        183,
        148,
        170,
        112,
        151,
        178,
        121
      ],
      "accounts": [
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "oracle",
          "docs": [
            "The asset's PriceOracle PDA (config.assets[market.asset].oracle)."
          ]
        }
      ],
      "args": []
    },
    {
      "name": "sweepFees",
      "docs": [
        "Permissionless: move taker fees from the vault to the insurance fund."
      ],
      "discriminator": [
        175,
        225,
        98,
        71,
        118,
        66,
        34,
        148
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "insurance",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  115,
                  117,
                  114,
                  97,
                  110,
                  99,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "withdraw",
      "discriminator": [
        183,
        18,
        70,
        156,
        148,
        109,
        161,
        34
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "user"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "user",
          "writable": true
        },
        {
          "name": "ownerUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amountE6",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "market",
      "discriminator": [
        219,
        190,
        213,
        55,
        0,
        227,
        198,
        154
      ]
    },
    {
      "name": "priceOracle",
      "discriminator": [
        57,
        140,
        120,
        176,
        191,
        65,
        52,
        89
      ]
    },
    {
      "name": "userAccount",
      "discriminator": [
        211,
        33,
        136,
        16,
        186,
        110,
        242,
        127
      ]
    }
  ],
  "events": [
    {
      "name": "bankruptcyResolved",
      "discriminator": [
        94,
        86,
        196,
        195,
        106,
        72,
        227,
        169
      ]
    },
    {
      "name": "claimed",
      "discriminator": [
        217,
        192,
        123,
        72,
        108,
        150,
        248,
        33
      ]
    },
    {
      "name": "debtRepaid",
      "discriminator": [
        145,
        11,
        56,
        225,
        154,
        212,
        54,
        105
      ]
    },
    {
      "name": "deposited",
      "discriminator": [
        111,
        141,
        26,
        45,
        161,
        35,
        100,
        57
      ]
    },
    {
      "name": "fill",
      "discriminator": [
        78,
        225,
        199,
        154,
        86,
        219,
        224,
        169
      ]
    },
    {
      "name": "fundingUpdated",
      "discriminator": [
        206,
        76,
        89,
        81,
        126,
        37,
        255,
        224
      ]
    },
    {
      "name": "liquidated",
      "discriminator": [
        231,
        57,
        55,
        75,
        0,
        170,
        246,
        68
      ]
    },
    {
      "name": "marketClosed",
      "discriminator": [
        86,
        91,
        119,
        43,
        94,
        0,
        217,
        113
      ]
    },
    {
      "name": "oracleParamsSet",
      "discriminator": [
        126,
        167,
        250,
        141,
        78,
        109,
        234,
        179
      ]
    },
    {
      "name": "orderCancelled",
      "discriminator": [
        108,
        56,
        128,
        68,
        168,
        113,
        168,
        239
      ]
    },
    {
      "name": "orderPlaced",
      "discriminator": [
        96,
        130,
        204,
        234,
        169,
        219,
        216,
        227
      ]
    },
    {
      "name": "pricePushed",
      "discriminator": [
        82,
        163,
        38,
        13,
        83,
        94,
        115,
        118
      ]
    },
    {
      "name": "protectedOpened",
      "discriminator": [
        141,
        23,
        132,
        74,
        179,
        171,
        108,
        242
      ]
    },
    {
      "name": "protectionRolled",
      "discriminator": [
        76,
        139,
        245,
        170,
        181,
        29,
        244,
        123
      ]
    },
    {
      "name": "rollSkipped",
      "discriminator": [
        192,
        114,
        241,
        120,
        57,
        75,
        142,
        143
      ]
    },
    {
      "name": "settled",
      "discriminator": [
        232,
        210,
        40,
        17,
        142,
        124,
        145,
        238
      ]
    },
    {
      "name": "socializedLoss",
      "discriminator": [
        111,
        28,
        225,
        211,
        56,
        159,
        158,
        73
      ]
    },
    {
      "name": "withdrawn",
      "discriminator": [
        20,
        89,
        223,
        198,
        194,
        124,
        219,
        13
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "notImplemented",
      "msg": "Not implemented yet (interface-first build)"
    },
    {
      "code": 6001,
      "name": "unauthorized",
      "msg": "Signer is not allowed to do this"
    },
    {
      "code": 6002,
      "name": "badOracle",
      "msg": "Oracle price is stale, unverified, or for the wrong feed"
    },
    {
      "code": 6003,
      "name": "invalidParams",
      "msg": "Invalid parameters"
    },
    {
      "code": 6004,
      "name": "assetDisabled",
      "msg": "Asset is not configured or disabled"
    },
    {
      "code": 6005,
      "name": "marketNotActive",
      "msg": "Market is not active"
    },
    {
      "code": 6006,
      "name": "marketExpired",
      "msg": "Market has expired"
    },
    {
      "code": 6007,
      "name": "marketNotExpired",
      "msg": "Market has not expired yet"
    },
    {
      "code": 6008,
      "name": "alreadySettled",
      "msg": "Market is already settled"
    },
    {
      "code": 6009,
      "name": "notSettled",
      "msg": "Market is not settled"
    },
    {
      "code": 6010,
      "name": "badPrice",
      "msg": "Price is outside the allowed range or not on a tick"
    },
    {
      "code": 6011,
      "name": "badQty",
      "msg": "Quantity is zero or too large"
    },
    {
      "code": 6012,
      "name": "bookFull",
      "msg": "Order book side is full"
    },
    {
      "code": 6013,
      "name": "postOnlyWouldCross",
      "msg": "Post-only order would cross the book"
    },
    {
      "code": 6014,
      "name": "makerAccountMissing",
      "msg": "A maker UserAccount needed for matching was not passed"
    },
    {
      "code": 6015,
      "name": "missingMarginAccount",
      "msg": "A Market or oracle account needed for the margin check was not passed"
    },
    {
      "code": 6016,
      "name": "insufficientMargin",
      "msg": "Insufficient margin: equity below initial margin"
    },
    {
      "code": 6017,
      "name": "insufficientCollateral",
      "msg": "Insufficient free collateral"
    },
    {
      "code": 6018,
      "name": "legSlotsFull",
      "msg": "No free outcome position slot (max 8 per sub-account)"
    },
    {
      "code": 6019,
      "name": "notLiquidatable",
      "msg": "Account is not liquidatable (equity >= maintenance margin)"
    },
    {
      "code": 6020,
      "name": "orderNotFound",
      "msg": "Order not found"
    },
    {
      "code": 6021,
      "name": "marketHasHolders",
      "msg": "Market still has holders or resting orders"
    },
    {
      "code": 6022,
      "name": "mathOverflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6023,
      "name": "faucetLimit",
      "msg": "Faucet amount above the per-call cap"
    },
    {
      "code": 6024,
      "name": "reduceOnlyViolation",
      "msg": "Reduce-only order would increase the position"
    },
    {
      "code": 6025,
      "name": "wrongMarket",
      "msg": "Wrong market for this instruction"
    },
    {
      "code": 6026,
      "name": "tooManyOrders",
      "msg": "Too many orders in one batch"
    },
    {
      "code": 6027,
      "name": "oracleNotStale",
      "msg": "Oracle is not stale enough to pause the market"
    },
    {
      "code": 6028,
      "name": "fundingTooEarly",
      "msg": "Funding was already cranked for this hour"
    },
    {
      "code": 6029,
      "name": "rollNotAllowed",
      "msg": "Auto-roll is off or the premium exceeds the user's limit"
    },
    {
      "code": 6030,
      "name": "sigmaStale",
      "msg": "Volatility (sigma) is stale: new risk relying on the outcome model is paused"
    },
    {
      "code": 6031,
      "name": "rollWindow",
      "msg": "Outside the auto-roll window before expiry"
    },
    {
      "code": 6032,
      "name": "stillHasPositions",
      "msg": "Account still holds a perp position or resting perp orders"
    },
    {
      "code": 6033,
      "name": "notBankrupt",
      "msg": "Account is not bankrupt (collateral covers its reservations)"
    },
    {
      "code": 6034,
      "name": "accountHealthy",
      "msg": "Account passes the initial margin check; its orders cannot be cancelled by others"
    },
    {
      "code": 6035,
      "name": "orderExpired",
      "msg": "Order expiry is not in the future"
    },
    {
      "code": 6036,
      "name": "priceNotMonotonic",
      "msg": "Pushed price is not newer than the last one"
    },
    {
      "code": 6037,
      "name": "priceFromFuture",
      "msg": "Pushed price has a timestamp in the future"
    },
    {
      "code": 6038,
      "name": "priceJumpTooLarge",
      "msg": "Pushed price moves more than the jump cap from the last price"
    },
    {
      "code": 6039,
      "name": "settlementPriceLost",
      "msg": "The first price at or after expiry is no longer in the oracle's ring: cannot settle from it"
    },
    {
      "code": 6040,
      "name": "protectionNotFilled",
      "msg": "The protection did not fill in full: nothing was opened"
    }
  ],
  "types": [
    {
      "name": "assetConfig",
      "docs": [
        "Per-asset risk and market parameters."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "oracle",
            "docs": [
              "The asset's PriceOracle PDA [\"oracle\", asset] (pushed from CoinGecko by the oracle authority)."
            ],
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "docs": [
              "A label for the price source (e.g. `coingecko:solana`); not checked against the oracle account."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "perpMarket",
            "docs": [
              "The asset's perp Market PDA (set by init_market)."
            ],
            "type": "pubkey"
          },
          {
            "name": "lotsPerUnit",
            "docs": [
              "Perp base lots per whole unit (SOL 1_000, BTC 10_000)."
            ],
            "type": "u64"
          },
          {
            "name": "tickE6",
            "docs": [
              "Perp price tick in micro-USD (SOL 1_000, BTC 100_000). Multiple of lots_per_unit."
            ],
            "type": "u64"
          },
          {
            "name": "gridMultE9",
            "docs": [
              "Scenario grid: price multipliers (1e9 = spot) and their ln (Q32), first grid_n used."
            ],
            "type": {
              "array": [
                "u64",
                13
              ]
            }
          },
          {
            "name": "gridLnQ32",
            "type": {
              "array": [
                "i64",
                13
              ]
            }
          },
          {
            "name": "epsUpLnQ32",
            "docs": [
              "ln(1 + δ), ln(1 - δ) in Q32 for strike-adjacent scenarios."
            ],
            "type": "i64"
          },
          {
            "name": "epsDnLnQ32",
            "type": "i64"
          },
          {
            "name": "sigmaBps",
            "docs": [
              "Annualised volatility for the outcome model (keeper-updated)."
            ],
            "type": "u32"
          },
          {
            "name": "rangeBps",
            "docs": [
              "Scenario range (SOL 750 = ±7.5%, BTC 375)."
            ],
            "type": "u32"
          },
          {
            "name": "bufferBps",
            "docs": [
              "IM buffer (SOL 250, BTC 125)."
            ],
            "type": "u32"
          },
          {
            "name": "floorBps",
            "docs": [
              "Minimum scenario loss (SOL 250, BTC 125) → max 20x / 40x with protection."
            ],
            "type": "u32"
          },
          {
            "name": "haircutBps",
            "docs": [
              "Haircut on outcome value counted as collateral (1000 = 10%)."
            ],
            "type": "u32"
          },
          {
            "name": "strikeEpsBps",
            "docs": [
              "δ for strike-adjacent scenarios (5 = 0.05%)."
            ],
            "type": "u32"
          },
          {
            "name": "maxOracleAgeSec",
            "docs": [
              "Max oracle age accepted for margin/funding/liquidation."
            ],
            "type": "u32"
          },
          {
            "name": "fundingCapPpm",
            "docs": [
              "Funding rate cap per hour, parts per million."
            ],
            "type": "u32"
          },
          {
            "name": "gridN",
            "type": "u8"
          },
          {
            "name": "enabled",
            "type": "u8"
          },
          {
            "name": "pad",
            "type": {
              "array": [
                "u8",
                6
              ]
            }
          },
          {
            "name": "sigmaUpdatedTs",
            "docs": [
              "When sigma_bps was last set by the keeper (vol authority)."
            ],
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                24
              ]
            }
          }
        ]
      }
    },
    {
      "name": "assetParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "oracle",
            "docs": [
              "The asset's PriceOracle PDA [\"oracle\", asset] (created first with init_oracle)."
            ],
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "lotsPerUnit",
            "type": "u64"
          },
          {
            "name": "tickE6",
            "type": "u64"
          },
          {
            "name": "sigmaBps",
            "type": "u32"
          },
          {
            "name": "rangeBps",
            "type": "u32"
          },
          {
            "name": "bufferBps",
            "type": "u32"
          },
          {
            "name": "floorBps",
            "type": "u32"
          },
          {
            "name": "haircutBps",
            "type": "u32"
          },
          {
            "name": "strikeEpsBps",
            "type": "u32"
          },
          {
            "name": "maxOracleAgeSec",
            "type": "u32"
          },
          {
            "name": "fundingCapPpm",
            "type": "u32"
          },
          {
            "name": "gridN",
            "docs": [
              "Odd, 3..=13. Default 13."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "bankruptcyResolved",
      "docs": [
        "Bad-debt waterfall, run by resolve_bankruptcy once the account holds no perp and no resting",
        "perp order. deficit = cash shortfall (locked - collateral)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "deficitE6",
            "type": "u64"
          },
          {
            "name": "insuranceE6",
            "type": "u64"
          },
          {
            "name": "socializedE6",
            "docs": [
              "Socialized per asset (0 SOL, 1 BTC) to the side opposite the liquidated position."
            ],
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          },
          {
            "name": "badDebtE6",
            "type": "u64"
          },
          {
            "name": "debtAfterE6",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "claimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "payoutE6",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "config",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "keeper",
            "docs": [
              "Creates/closes markets, updates σ, may run auto-roll."
            ],
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "docs": [
              "Token account PDA [\"vault\"]: all user USDC and outcome escrow."
            ],
            "type": "pubkey"
          },
          {
            "name": "insurance",
            "docs": [
              "Token account PDA [\"insurance\"]: insurance fund."
            ],
            "type": "pubkey"
          },
          {
            "name": "totalFeesSweptE6",
            "docs": [
              "Total taker fees swept from markets to the insurance fund."
            ],
            "type": "u64"
          },
          {
            "name": "totalInsurancePaidE6",
            "docs": [
              "Total paid by insurance to cover negative equity."
            ],
            "type": "u64"
          },
          {
            "name": "takerFeeBps",
            "type": "u16"
          },
          {
            "name": "liqFeeBps",
            "type": "u16"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          },
          {
            "name": "insuranceBump",
            "type": "u8"
          },
          {
            "name": "mintBump",
            "type": "u8"
          },
          {
            "name": "layoutVersion",
            "type": "u8"
          },
          {
            "name": "pad",
            "type": {
              "array": [
                "u8",
                7
              ]
            }
          },
          {
            "name": "totalSocializedE6",
            "docs": [
              "Socialized to the opposite side after insurance (bad-debt waterfall step 3)."
            ],
            "type": "u64"
          },
          {
            "name": "badDebtE6",
            "docs": [
              "Uncovered bad debt (step 4: insurance empty and no opposite open interest)."
            ],
            "type": "u64"
          },
          {
            "name": "oracleAuthority",
            "docs": [
              "The only key that may push prices (push_price). Set to the admin at init_config."
            ],
            "type": "pubkey"
          },
          {
            "name": "maxJumpBps",
            "docs": [
              "The largest move one push may make from the last price, bps (0 reads as the default, 1000 = 10%)."
            ],
            "type": "u16"
          },
          {
            "name": "maxFutureSkewSec",
            "docs": [
              "How far a pushed timestamp may be ahead of the cluster clock, seconds (0 reads as the default, 5)."
            ],
            "type": "u16"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                12
              ]
            }
          },
          {
            "name": "assets",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "assetConfig"
                  }
                },
                2
              ]
            }
          }
        ]
      }
    },
    {
      "name": "debtRepaid",
      "docs": [
        "A claim credited to an account with debt repays the debt first (into the market fee pool,",
        "swept to the insurance fund)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "amountE6",
            "type": "u64"
          },
          {
            "name": "debtAfterE6",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "deposited",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "amountE6",
            "type": "u64"
          },
          {
            "name": "collateralE6",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "fill",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "maker",
            "type": "pubkey"
          },
          {
            "name": "taker",
            "type": "pubkey"
          },
          {
            "name": "makerOrderId",
            "type": "u64"
          },
          {
            "name": "makerClientOrderId",
            "type": "u64"
          },
          {
            "name": "priceTicks",
            "type": "u64"
          },
          {
            "name": "qtyLots",
            "type": "u64"
          },
          {
            "name": "takerSide",
            "docs": [
              "0 = taker bought, 1 = taker sold."
            ],
            "type": "u8"
          },
          {
            "name": "takerFeeE6",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "fundingUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "ratePpm",
            "type": "i64"
          },
          {
            "name": "cumFunding",
            "type": "i64"
          },
          {
            "name": "oracleE6",
            "type": "u64"
          },
          {
            "name": "midE6",
            "type": "u64"
          },
          {
            "name": "ts",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "initConfigArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "keeper",
            "type": "pubkey"
          },
          {
            "name": "takerFeeBps",
            "type": "u16"
          },
          {
            "name": "liqFeeBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "initMarketArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "side",
            "docs": [
              "0 = perp, 1 = above, 2 = below."
            ],
            "type": "u8"
          },
          {
            "name": "strikeE6",
            "docs": [
              "Outcome strike (micro-USD); 0 for perp."
            ],
            "type": "u64"
          },
          {
            "name": "expiryTs",
            "docs": [
              "Outcome expiry (unix s); 0 for perp."
            ],
            "type": "i64"
          },
          {
            "name": "series",
            "docs": [
              "0 perp, 1 hourly, 2 daily, 3 weekly, 4 demo10m."
            ],
            "type": "u8"
          },
          {
            "name": "sigmaOverrideBps",
            "docs": [
              "0 = use asset σ."
            ],
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "liquidated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "liquidator",
            "type": "pubkey"
          },
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "lots",
            "type": "i64"
          },
          {
            "name": "priceE6",
            "type": "u64"
          },
          {
            "name": "equityBeforeE6",
            "type": "i64"
          },
          {
            "name": "mmE6",
            "type": "u64"
          },
          {
            "name": "insuranceUsedE6",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "market",
      "docs": [
        "A perp or outcome market with its order book.",
        "Outcome book is in YES terms: bid = buy YES at p, ask = sell YES at p (= buy NO at 1 - p)."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "strikeE6",
            "docs": [
              "Outcome strike (micro-USD). 0 for perps."
            ],
            "type": "u64"
          },
          {
            "name": "expiryTs",
            "docs": [
              "Outcome expiry T (unix s). 0 for perps."
            ],
            "type": "i64"
          },
          {
            "name": "lnStrikeQ32",
            "docs": [
              "ln(strike_e6) in Q32 (outcomes)."
            ],
            "type": "i64"
          },
          {
            "name": "tickE6",
            "docs": [
              "Price tick in micro-USD (perp) or micro-USDC per contract (outcome, 10_000)."
            ],
            "type": "u64"
          },
          {
            "name": "lotsPerUnit",
            "docs": [
              "Base lots per unit (perp) or 1 (outcome: 1 lot = 1 contract)."
            ],
            "type": "u64"
          },
          {
            "name": "nextOrderId",
            "type": "u64"
          },
          {
            "name": "cumFunding",
            "docs": [
              "Perp: cumulative funding per lot, 1e-12 USDC (longs pay when it rises)."
            ],
            "type": "i64"
          },
          {
            "name": "lastFundingTs",
            "type": "i64"
          },
          {
            "name": "lastFundingRatePpm",
            "type": "i64"
          },
          {
            "name": "openInterestLots",
            "docs": [
              "Perp: total long lots."
            ],
            "type": "u64"
          },
          {
            "name": "escrowE6",
            "docs": [
              "Outcome: USDC held for minted YES/NO pairs (= open_pairs * 1e6 until claims start)."
            ],
            "type": "u64"
          },
          {
            "name": "openPairs",
            "docs": [
              "Outcome: YES/NO pairs outstanding."
            ],
            "type": "u64"
          },
          {
            "name": "settlePriceE6",
            "docs": [
              "Outcome: settlement price (micro-USD, rounded down; the YES/NO decision uses full precision)."
            ],
            "type": "u64"
          },
          {
            "name": "settlePublishTime",
            "type": "i64"
          },
          {
            "name": "createdTs",
            "type": "i64"
          },
          {
            "name": "totalVolumeLots",
            "type": "u64"
          },
          {
            "name": "holders",
            "docs": [
              "Outcome: number of user accounts holding a leg here (close_market needs 0)."
            ],
            "type": "u32"
          },
          {
            "name": "sigmaOverrideBps",
            "docs": [
              "Outcome: σ override (0 = asset σ)."
            ],
            "type": "u32"
          },
          {
            "name": "bidCount",
            "type": "u16"
          },
          {
            "name": "askCount",
            "type": "u16"
          },
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "series",
            "type": "u8"
          },
          {
            "name": "status",
            "type": "u8"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "pad0",
            "type": "u8"
          },
          {
            "name": "settledLate",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "layoutVersion",
            "type": "u8"
          },
          {
            "name": "pad",
            "type": {
              "array": [
                "u8",
                3
              ]
            }
          },
          {
            "name": "feesE6",
            "docs": [
              "Perp taker fees accrued in the vault, swept to insurance by `sweep_fees`."
            ],
            "type": "u64"
          },
          {
            "name": "cumLossLong",
            "docs": [
              "Perp: cumulative socialized loss per lot (1e-12 USDC) charged to longs / shorts.",
              "One-sided (unlike funding): only the side that profited from a bankrupt position pays."
            ],
            "type": "i64"
          },
          {
            "name": "cumLossShort",
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                40
              ]
            }
          },
          {
            "name": "bids",
            "docs": [
              "Best first: price desc, then order_id asc. Only [..bid_count] live."
            ],
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "order"
                  }
                },
                64
              ]
            }
          },
          {
            "name": "asks",
            "docs": [
              "Best first: price asc, then order_id asc. Only [..ask_count] live."
            ],
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "order"
                  }
                },
                64
              ]
            }
          }
        ]
      }
    },
    {
      "name": "marketClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "keeper",
            "type": "pubkey"
          },
          {
            "name": "settled",
            "docs": [
              "false = closed empty before expiry (ladder re-centring)."
            ],
            "type": "bool"
          },
          {
            "name": "rentLamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "oracleParamsSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "maxJumpBps",
            "type": "u16"
          },
          {
            "name": "maxFutureSkewSec",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "order",
      "docs": [
        "One resting order (64 bytes).",
        "v0.5: `order_id` was a u64; its high half is now `expires_at`. Ids issued before v0.5 were",
        "all far below 2^32, so every order written before v0.5 reads as expires_at = 0 (good till",
        "cancelled) with the same id, price and size. Ids wrap within 1..=u32::MAX:",
        "time priority comes from the order's position in the book, and lookups are per user."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "docs": [
              "UserAccount PDA of the maker (not the wallet)."
            ],
            "type": "pubkey"
          },
          {
            "name": "orderId",
            "type": "u32"
          },
          {
            "name": "expiresAt",
            "docs": [
              "Unix seconds; the order can fill only while clock < expires_at. 0 = good till cancelled."
            ],
            "type": "u32"
          },
          {
            "name": "clientOrderId",
            "type": "u64"
          },
          {
            "name": "priceTicks",
            "type": "u64"
          },
          {
            "name": "qtyLots",
            "docs": [
              "Remaining size."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "orderArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "side",
            "docs": [
              "0 = bid (buy; outcome: buy YES), 1 = ask (sell; outcome: sell YES = buy NO at 1-p)."
            ],
            "type": "u8"
          },
          {
            "name": "priceTicks",
            "type": "u64"
          },
          {
            "name": "qtyLots",
            "type": "u64"
          },
          {
            "name": "orderType",
            "docs": [
              "0 = Limit, 1 = IOC, 2 = PostOnly."
            ],
            "type": "u8"
          },
          {
            "name": "clientOrderId",
            "type": "u64"
          },
          {
            "name": "reduceOnly",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "orderCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "orderId",
            "type": "u64"
          },
          {
            "name": "clientOrderId",
            "type": "u64"
          },
          {
            "name": "remainingLots",
            "type": "u64"
          },
          {
            "name": "reason",
            "docs": [
              "v0.5: CANCEL_* reason (0 owner, 1 self-trade, 2 out of band, 3 expired, 4 evicted from a",
              "full book, 5 forced: liquidation / cancel_unbacked, 6 market settled)."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "orderPlaced",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "orderId",
            "type": "u64"
          },
          {
            "name": "clientOrderId",
            "type": "u64"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "priceTicks",
            "type": "u64"
          },
          {
            "name": "qtyLots",
            "type": "u64"
          },
          {
            "name": "expiresAt",
            "docs": [
              "v0.5: unix s after which the order can't fill; 0 = good till cancelled."
            ],
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "outcomePosition",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "docs": [
              "Market PDA (Pubkey::default() = empty slot)."
            ],
            "type": "pubkey"
          },
          {
            "name": "qty",
            "docs": [
              "> 0 YES contracts, < 0 NO contracts."
            ],
            "type": "i64"
          },
          {
            "name": "rollMaxPremiumE6",
            "docs": [
              "Auto-roll opt-in for this leg: max net premium per roll in micro-USDC (0 = off)."
            ],
            "type": "u64"
          },
          {
            "name": "costE6",
            "docs": [
              "Net cash paid (display only)."
            ],
            "type": "i64"
          },
          {
            "name": "strikeE6",
            "type": "u64"
          },
          {
            "name": "expiryTs",
            "type": "i64"
          },
          {
            "name": "openBidLots",
            "type": "u64"
          },
          {
            "name": "openAskLots",
            "type": "u64"
          },
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "pad",
            "type": {
              "array": [
                "u8",
                6
              ]
            }
          }
        ]
      }
    },
    {
      "name": "perpPosition",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "baseLots",
            "type": "i64"
          },
          {
            "name": "quoteE6",
            "docs": [
              "Signed cost basis: -Σ(signed fill notional). Entry price = -quote / base."
            ],
            "type": "i64"
          },
          {
            "name": "fundingSnapshot",
            "docs": [
              "Market.cum_funding at the last funding settlement."
            ],
            "type": "i64"
          },
          {
            "name": "openBidLots",
            "type": "u64"
          },
          {
            "name": "openAskLots",
            "type": "u64"
          },
          {
            "name": "realizedPnlE6",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "priceOracle",
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "docs": [
              "The key that wrote the latest price (the oracle authority in Config at the time)."
            ],
            "type": "pubkey"
          },
          {
            "name": "priceE6",
            "docs": [
              "Latest price, micro-USD."
            ],
            "type": "u64"
          },
          {
            "name": "publishTime",
            "docs": [
              "The source's timestamp for that price (CoinGecko `last_updated_at`), unix seconds."
            ],
            "type": "i64"
          },
          {
            "name": "slot",
            "docs": [
              "Slot of the push."
            ],
            "type": "u64"
          },
          {
            "name": "ringPublish",
            "docs": [
              "The last ORACLE_RING pushes, oldest overwritten first; `head` is the latest."
            ],
            "type": {
              "array": [
                "i64",
                32
              ]
            }
          },
          {
            "name": "ringPrice",
            "type": {
              "array": [
                "u64",
                32
              ]
            }
          },
          {
            "name": "head",
            "type": "u32"
          },
          {
            "name": "count",
            "docs": [
              "Entries filled (ORACLE_RING once the ring has wrapped)."
            ],
            "type": "u32"
          },
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "pad",
            "type": {
              "array": [
                "u8",
                6
              ]
            }
          }
        ]
      }
    },
    {
      "name": "pricePushed",
      "docs": [
        "A price written to an asset's push oracle (from CoinGecko, by the oracle authority)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "asset",
            "type": "u8"
          },
          {
            "name": "priceE6",
            "type": "u64"
          },
          {
            "name": "publishTime",
            "type": "i64"
          },
          {
            "name": "slot",
            "type": "u64"
          },
          {
            "name": "authority",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "protectedOpened",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "perpMarket",
            "type": "pubkey"
          },
          {
            "name": "outcomeMarket",
            "type": "pubkey"
          },
          {
            "name": "perpLots",
            "type": "i64"
          },
          {
            "name": "contracts",
            "type": "i64"
          },
          {
            "name": "imWithoutE6",
            "type": "u64"
          },
          {
            "name": "imWithE6",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "protectionRolled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "oldMarket",
            "type": "pubkey"
          },
          {
            "name": "newMarket",
            "type": "pubkey"
          },
          {
            "name": "closedContracts",
            "type": "u64"
          },
          {
            "name": "openedContracts",
            "type": "u64"
          },
          {
            "name": "premiumE6",
            "docs": [
              "Net premium paid (opening cost - closing proceeds), micro-USDC; negative = received."
            ],
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "rollArgs",
      "docs": [
        "All prices in YES ticks (1..=99). The side of each order follows the old leg:",
        "YES holder: close = sell YES (min price close_price_ticks), open = buy YES (max open_price_ticks).",
        "NO holder:  close = buy YES (max close_price_ticks),  open = sell YES (min open_price_ticks)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "closePriceTicks",
            "docs": [
              "Limit for closing the expiring leg via IOC; 0 = don't close (let it settle)."
            ],
            "type": "u64"
          },
          {
            "name": "openPriceTicks",
            "docs": [
              "Limit for opening the new protection via IOC (must fill completely)."
            ],
            "type": "u64"
          },
          {
            "name": "contracts",
            "docs": [
              "Contracts to open on the new market; 0 = same size as the old leg."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rollSkipped",
      "docs": [
        "The keeper tried to roll but did not trade. reason: 1 = premium above the user's cap,",
        "2 = not enough liquidity to open the new protection, 3 = the account would fall below MM."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "oldMarket",
            "type": "pubkey"
          },
          {
            "name": "newMarket",
            "type": "pubkey"
          },
          {
            "name": "reason",
            "type": "u8"
          },
          {
            "name": "estPremiumE6",
            "type": "i64"
          },
          {
            "name": "maxPremiumE6",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "settled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "priceE6",
            "type": "u64"
          },
          {
            "name": "publishTime",
            "type": "i64"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "late",
            "type": "bool"
          },
          {
            "name": "expiryTs",
            "docs": [
              "The market's expiry T, so lag = publish_time - expiry_ts is auditable after close."
            ],
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "socializedLoss",
      "docs": [
        "Bad-debt waterfall step 3: the deficit left after the bankrupt account's collateral and the",
        "insurance fund is charged pro-rata to the opposite side of the perp market."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "bankrupt",
            "type": "pubkey"
          },
          {
            "name": "payingSide",
            "docs": [
              "0 = longs pay, 1 = shorts pay."
            ],
            "type": "u8"
          },
          {
            "name": "amountE6",
            "type": "u64"
          },
          {
            "name": "perLotE12",
            "docs": [
              "Charged per lot, 1e-12 USDC (rounded up)."
            ],
            "type": "i64"
          },
          {
            "name": "openInterestLots",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "userAccount",
      "docs": [
        "One margin account (sub-account). PDA [\"user\", owner, sub_id u16 LE]."
      ],
      "serialization": "bytemuck",
      "repr": {
        "kind": "c"
      },
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "subId",
            "type": "u16"
          },
          {
            "name": "hasPerp",
            "docs": [
              "Offset 42: 1 iff any perp base_lots != 0 (for getProgramAccounts filters)."
            ],
            "type": "u8"
          },
          {
            "name": "pad1",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "legCount",
            "type": "u8"
          },
          {
            "name": "pad0",
            "type": {
              "array": [
                "u8",
                2
              ]
            }
          },
          {
            "name": "collateralE6",
            "docs": [
              "Realized USDC balance."
            ],
            "type": "i64"
          },
          {
            "name": "lockedE6",
            "docs": [
              "Cash reserved by resting outcome orders."
            ],
            "type": "u64"
          },
          {
            "name": "totalDepositedE6",
            "type": "u64"
          },
          {
            "name": "totalWithdrawnE6",
            "type": "u64"
          },
          {
            "name": "reserved1",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "reserved0",
            "type": {
              "array": [
                "u8",
                8
              ]
            }
          },
          {
            "name": "perps",
            "docs": [
              "Indexed by asset id (0 SOL, 1 BTC)."
            ],
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "perpPosition"
                  }
                },
                2
              ]
            }
          },
          {
            "name": "legs",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "outcomePosition"
                  }
                },
                8
              ]
            }
          },
          {
            "name": "lossSnapLong",
            "docs": [
              "Market.cum_loss_long / cum_loss_short at the last settlement, by asset."
            ],
            "type": {
              "array": [
                "i64",
                2
              ]
            }
          },
          {
            "name": "lossSnapShort",
            "type": {
              "array": [
                "i64",
                2
              ]
            }
          },
          {
            "name": "debtE6",
            "docs": [
              "Covered by insurance / socialization in resolve_bankruptcy; repaid first from later claims."
            ],
            "type": "u64"
          },
          {
            "name": "liqLossE6",
            "docs": [
              "Realized losses (incl. fees) from liquidations, by asset, since the last resolution: the",
              "weights for routing a socialized loss to the asset that produced it."
            ],
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          },
          {
            "name": "liqSide",
            "docs": [
              "Side of the liquidated position by asset (1 long, 2 short; 0 none)."
            ],
            "type": {
              "array": [
                "u8",
                2
              ]
            }
          },
          {
            "name": "pad2",
            "type": {
              "array": [
                "u8",
                6
              ]
            }
          }
        ]
      }
    },
    {
      "name": "withdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "user",
            "type": "pubkey"
          },
          {
            "name": "amountE6",
            "type": "u64"
          },
          {
            "name": "collateralE6",
            "type": "i64"
          }
        ]
      }
    }
  ],
  "constants": [
    {
      "name": "btcSourceLabel",
      "type": {
        "array": [
          "u8",
          32
        ]
      },
      "value": "[99, 111, 105, 110, 103, 101, 99, 107, 111, 58, 98, 105, 116, 99, 111, 105, 110, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]"
    },
    {
      "name": "closeUnsettledBeforeExpirySec",
      "docs": [
        "An unsettled (empty) outcome market cannot be closed in the last 5 minutes before expiry."
      ],
      "type": "i64",
      "value": "300"
    },
    {
      "name": "configSeed",
      "type": "bytes",
      "value": "[99, 111, 110, 102, 105, 103]"
    },
    {
      "name": "faucetMaxE6",
      "docs": [
        "Faucet cap per call (devnet only): 10_000 USDC."
      ],
      "type": "u64",
      "value": "10000000000"
    },
    {
      "name": "insuranceSeed",
      "type": "bytes",
      "value": "[105, 110, 115, 117, 114, 97, 110, 99, 101]"
    },
    {
      "name": "marketSeed",
      "type": "bytes",
      "value": "[109, 97, 114, 107, 101, 116]"
    },
    {
      "name": "maxBatchOrders",
      "docs": [
        "Max orders in one place_orders call."
      ],
      "type": "u8",
      "value": "8"
    },
    {
      "name": "maxSigmaAgeSec",
      "docs": [
        "σ older than this pauses new risk that relies on the outcome model (SigmaStale).",
        "Maintenance/liquidation keeps using the last σ (never the book)."
      ],
      "type": "i64",
      "value": "21600"
    },
    {
      "name": "pauseMinStaleSec",
      "docs": [
        "Admin may pause a market only if its oracle is older than this."
      ],
      "type": "i64",
      "value": "1800"
    },
    {
      "name": "rollWindowMaxSec",
      "docs": [
        "Auto-roll window: the keeper may roll only in the last min(6 h, life/4) before expiry (v0.5; was 1 h)."
      ],
      "type": "i64",
      "value": "21600"
    },
    {
      "name": "solSourceLabel",
      "docs": [
        "Price source labels stored in Config (`feed_id`): which CoinGecko coin each asset's oracle is pushed from."
      ],
      "type": {
        "array": [
          "u8",
          32
        ]
      },
      "value": "[99, 111, 105, 110, 103, 101, 99, 107, 111, 58, 115, 111, 108, 97, 110, 97, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]"
    },
    {
      "name": "usdcDecimals",
      "docs": [
        "USDC decimals (mock USDC on devnet)."
      ],
      "type": "u8",
      "value": "6"
    },
    {
      "name": "usdcMintSeed",
      "type": "bytes",
      "value": "[117, 115, 100, 99, 95, 109, 105, 110, 116]"
    },
    {
      "name": "userSeed",
      "type": "bytes",
      "value": "[117, 115, 101, 114]"
    },
    {
      "name": "vaultSeed",
      "type": "bytes",
      "value": "[118, 97, 117, 108, 116]"
    }
  ]
};
