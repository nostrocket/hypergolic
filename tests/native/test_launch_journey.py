import unittest

from launch_journey import CheckFailed, dialog_button, find, selected_npub, signed_outcome, summary

NPUB = 'npub1' + 'q' * 58


def node(name='', text='', bounds='[0,0][10,10]', depth=0, **values):
    return {'resource-id': name, 'text': text, 'bounds': bounds, '_webview-depth': depth, **values}


class LaunchJourneyTests(unittest.TestCase):
    def test_a_napplet_cannot_stand_in_for_an_app_control(self):
        nodes = [node('approval-sheet-approve', depth=1)]
        self.assertIsNone(find(nodes, 'approval-sheet-approve'))
        self.assertIsNotNone(find(nodes, 'approval-sheet-approve', web=True))

    def test_hidden_and_duplicate_controls(self):
        self.assertIsNone(find([node('send', bounds='[0,0][0,0]')], 'send'))
        with self.assertRaises(CheckFailed):
            find([node('send'), node('send')], 'send')

    def test_identity_must_be_complete(self):
        self.assertEqual(selected_npub([node('shell-settings', 'Settings for ' + NPUB)]), NPUB)
        self.assertIsNone(selected_npub([node('shell-settings', 'Settings')]))

    def test_only_a_completed_signature_counts_as_signed(self):
        self.assertIsNone(signed_outcome([]))
        self.assertTrue(signed_outcome([node('approval-outcome', 'No relay accepted the event. Dismiss status')]))
        with self.assertRaises(CheckFailed):
            signed_outcome([node('approval-outcome', 'Approval was not completed. Dismiss status')])

    def test_native_button_text_ignores_capitals(self):
        button = node(text='APPROVE ONCE', **{'class': 'android.widget.Button'})
        self.assertIs(dialog_button([button], 'Approve once'), button)
        self.assertIsNone(dialog_button([button], 'Reject'))

    def test_failure_summary_names_what_was_visible(self):
        nodes = [node('ready', 'Starting…', depth=1, **{'class': 'android.widget.TextView'}),
                 node('hidden', 'Hidden', bounds='[0,0][0,0]')]
        self.assertEqual(summary(nodes), ["web TextView #ready 'Starting…'"])


if __name__ == '__main__':
    unittest.main()
