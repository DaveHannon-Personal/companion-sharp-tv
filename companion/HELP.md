## Sharp TV FB

This module connects to a Sharp TV and provides power control, input selection, volume control, and power-state feedback via Companion.

### Features
- Power ON / OFF / Toggle
- Periodic power-state polling
- Feedbacks for power-on and power-off
- Companion variables: `power_state`, `power_state_text`
- Input selection, volume, mute, channel control, and raw command execution

### Requirements
- Companion 4.x or newer
- Sharp TV with network control enabled
- Network card mode enabled on the TV

### Notes
- The module relies on periodic polling to keep the current power state up to date.
- Disable energy-saving features on the TV if it prevents network control.
