# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual status/label strings used in this repo's local markdown issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |
| *(execution lifecycle)*    | `in-progress`        | Currently being built by `/trendify-build` |
| *(execution lifecycle)*    | `done`               | Verified green (`yarn verify`) + audited |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), record the corresponding string in the `Status:` header of the markdown ticket in `.scratch/`.
