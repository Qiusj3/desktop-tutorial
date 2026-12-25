#include "door_switch.h"

#include "config.h"

void DoorSwitch::begin() {
  pinMode(PIN_DOOR_SWITCH, INPUT_PULLUP);
  const bool raw = (digitalRead(PIN_DOOR_SWITCH) == DOOR_OPEN_LEVEL);
  candidate_      = raw;
  open_           = raw;
  candidateSince_ = millis();
  lastActivityMs_ = raw ? millis() : 0;
  if (raw) openCount_ = 1;
  DBG("door: %s (pin %d)", open_ ? "OPEN at boot" : "closed", PIN_DOOR_SWITCH);
}

void DoorSwitch::service(uint32_t nowMs) {
  const bool raw = (digitalRead(PIN_DOOR_SWITCH) == DOOR_OPEN_LEVEL);
  if (raw != candidate_) {
    candidate_      = raw;
    candidateSince_ = nowMs;
  }

  if (candidate_ != open_ && (nowMs - candidateSince_) >= DOOR_DEBOUNCE_MS) {
    open_ = candidate_;
    lastActivityMs_ = nowMs;
    if (open_) ++openCount_;
    DBG("door: %s (count=%lu)", open_ ? "OPEN" : "closed",
        (unsigned long)openCount_);
  }
  if (open_) lastActivityMs_ = nowMs;
}

bool DoorSwitch::disturbed(uint32_t nowMs) const {
  if (open_) return true;
  return lastActivityMs_ != 0 &&
         (nowMs - lastActivityMs_) < DOOR_DISTURB_HOLD_MS;
}
