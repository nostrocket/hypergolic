import {BackupReminder as Reminder} from '../../src/shell/BackupReminder';
import {OwnerContext} from '../../src/shell/IdentityOwnerContext';

export const BackupReminder = ({reminders, ...props}) =>
  <OwnerContext value={{backupReminders: reminders}}><Reminder {...props} /></OwnerContext>;
