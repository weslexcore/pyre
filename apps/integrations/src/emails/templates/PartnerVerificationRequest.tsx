import { Button, Hr, Link, Text } from '@react-email/components';
import { button, COLORS, EmailLayout, heading, text } from '../components/EmailLayout';
import { type EditableTemplate, str, yes } from '../editable';
import type { PartnerVerificationRequestProps } from '../types';

// To the partner's contact: one click confirms or denies a customer's claimed
// membership. The links are HMAC-signed and single-use, so forwarding this
// email doesn't leak anything reusable.

const detail = {
  ...text,
  margin: '0 0 4px',
};

const denyLink = {
  color: COLORS.creme,
  fontSize: '14px',
  textDecoration: 'underline',
};

export function PartnerVerificationRequest({
  partnerName,
  customerName,
  customerEmail,
  customerPhone,
  partnerMemberEmail,
  confirmUrl,
  denyUrl,
  expiresDays,
  otherRecipientCount = 0,
}: PartnerVerificationRequestProps) {
  return (
    <EmailLayout preview={`Is ${customerName} a ${partnerName} member?`}>
      <Text style={heading}>Membership check from Pyre</Text>
      <Text style={text}>
        {customerName} asked for the {partnerName} member discount at Pyre. If they're an active
        member, one click below verifies them and they'll get their discount automatically at our
        checkout.
      </Text>

      <Text style={detail}>
        <strong>Name:</strong> {customerName}
      </Text>
      <Text
        style={{ ...detail, margin: customerPhone || partnerMemberEmail ? '0 0 4px' : '0 0 20px' }}
      >
        <strong>Email:</strong> {customerEmail}
      </Text>
      {customerPhone && (
        <Text style={{ ...detail, margin: partnerMemberEmail ? '0 0 4px' : '0 0 20px' }}>
          <strong>Phone:</strong> {customerPhone}
        </Text>
      )}
      {partnerMemberEmail && (
        <Text style={{ ...detail, margin: '0 0 20px' }}>
          <strong>Email on their {partnerName} account:</strong> {partnerMemberEmail}
        </Text>
      )}

      <Button href={confirmUrl} style={button}>
        Confirm - they're a member
      </Button>
      <Text style={{ ...text, margin: '0 0 24px' }}>
        <Link href={denyUrl} style={denyLink}>
          Not a member? Let us know
        </Link>
      </Text>

      <Hr style={{ borderColor: COLORS.sky, margin: '4px 0 20px' }} />
      {otherRecipientCount > 0 && (
        <Text style={text}>
          We sent this to {otherRecipientCount} other{' '}
          {otherRecipientCount === 1 ? 'person' : 'people'} on your team as well — whoever gets to
          it first is enough, no need to coordinate.
        </Text>
      )}
      <Text style={text}>
        These links expire in {expiresDays} days. Questions? Just reply to this email.
      </Text>
      <Text style={text}>Thanks! Wes + Julien, Pyre Sauna</Text>
    </EmailLayout>
  );
}

PartnerVerificationRequest.PreviewProps = {
  partnerName: 'BFT Carytown',
  customerName: 'Jane Doe',
  customerEmail: 'jane@example.com',
  customerPhone: '+18045550123',
  partnerMemberEmail: 'jane.doe@gmail.com',
  confirmUrl: 'https://pyre-integrations.vercel.app/api/partner/decision?token=preview-confirm',
  denyUrl: 'https://pyre-integrations.vercel.app/api/partner/decision?token=preview-deny',
  expiresDays: 14,
  otherRecipientCount: 2,
} satisfies PartnerVerificationRequestProps;

/** Its words live in email_templates; this fills them in (see emails/editable). */
export const partnerVerificationRequestEditable: EditableTemplate<'partner-verification-request'> =
  {
    values: (p) => ({
      partnerName: p.partnerName,
      customerName: p.customerName,
      customerEmail: p.customerEmail,
      customerPhone: str(p.customerPhone),
      partnerMemberEmail: str(p.partnerMemberEmail),
      confirmUrl: p.confirmUrl,
      denyUrl: p.denyUrl,
      expiresDays: str(p.expiresDays),
      otherRecipientCount: str(p.otherRecipientCount ?? 0),
      otherRecipientIsOne: yes(p.otherRecipientCount === 1),
    }),
  };

export default PartnerVerificationRequest;
