import { Button, Img, Link, Section, Text } from '@react-email/components';
import {
  APPLE_MAPS_URL,
  DIRECTIONS_URL,
  getConfirmationContent,
  locationLines,
  VENUE,
} from '@/lib/email/confirmation-content';
import { PARKING_DIRECTIONS } from '@/lib/email/faq-content';
import { type EditableTemplate, str } from '../editable';
import type { ConfirmationEmailProps } from '../types';
import { ASSET_BASE, proxyImageUrl } from './assets';
import { button, COLORS, EmailLayout, heading, text } from './EmailLayout';

// The event photo sits below the details card so the essentials (when, where)
// stay above the fold on a phone — a square or portrait Momence image at full
// width used to push them a whole screen down.
const sessionImage = {
  width: '100%',
  height: 'auto',
  borderRadius: '8px',
  margin: '0 0 24px',
};

const detailsSection = {
  backgroundColor: COLORS.blackSoft,
  borderRadius: '8px',
  margin: '0 0 24px',
  padding: '20px 24px',
};

const labelStyle = {
  color: COLORS.gold,
  fontSize: '12px',
  letterSpacing: '0.06em',
  margin: '0 0 4px',
  textTransform: 'uppercase' as const,
  fontFamily: 'monospace',
};

// Gap above every label after the first, so the card reads as stacked groups.
const groupLabelStyle = {
  ...labelStyle,
  margin: '20px 0 4px',
};

const faqLabelStyle = {
  ...labelStyle,
  color: COLORS.sky,
};

// The two lines a guest actually needs on the day — date and time — are the
// largest type in the email.
const bigValueStyle = {
  color: COLORS.creme,
  fontSize: '20px',
  fontWeight: 700,
  lineHeight: '28px',
  margin: 0,
};

const valueStyle = {
  color: COLORS.creme,
  fontSize: '16px',
  lineHeight: '24px',
  margin: 0,
};

const valueBoldStyle = {
  ...valueStyle,
  fontWeight: 700,
};

const noteStyle = {
  color: 'rgba(245, 241, 233, 0.8)',
  fontSize: '14px',
  lineHeight: '21px',
  margin: '6px 0 0',
};

const faqAnswerStyle = {
  color: COLORS.creme,
  fontSize: '16px',
  margin: '0 0 14px',
};

const inlineLinkStyle = {
  color: COLORS.creme,
  fontSize: '14px',
  textDecoration: 'underline',
};

const directionsButton = {
  ...button,
  fontSize: '14px',
  padding: '10px 18px',
  margin: '14px 12px 0 0',
};

/** When, where and add-to-calendar, on a card. The slot "booking-details". */
function BookingDetails({
  dateLabel,
  timeLabel,
  arrivalLabel,
  location,
  calendarLinks,
}: Pick<
  ConfirmationEmailProps,
  'dateLabel' | 'timeLabel' | 'arrivalLabel' | 'location' | 'calendarLinks'
>) {
  const whereLines = locationLines(location);
  return (
    <Section style={detailsSection}>
      <Text style={labelStyle}>When</Text>
      <Text style={bigValueStyle}>{dateLabel}</Text>
      {timeLabel && <Text style={bigValueStyle}>{timeLabel}</Text>}
      {arrivalLabel && <Text style={noteStyle}>{arrivalLabel}</Text>}

      <Text style={groupLabelStyle}>Where</Text>
      {whereLines.map((line, index) => (
        <Text key={line} style={index === 0 ? valueBoldStyle : valueStyle}>
          {line}
        </Text>
      ))}
      <Text style={{ margin: 0 }}>
        <Button href={DIRECTIONS_URL} style={directionsButton}>
          Get directions
        </Button>
        <Link href={APPLE_MAPS_URL} style={inlineLinkStyle}>
          Apple Maps
        </Link>
      </Text>
      <Text style={noteStyle}>Parking: {PARKING_DIRECTIONS}</Text>

      {calendarLinks && (
        <>
          <Text style={groupLabelStyle}>Add to calendar</Text>
          <Text style={valueStyle}>
            <Link href={calendarLinks.google} style={inlineLinkStyle}>
              Google
            </Link>
            {calendarLinks.ics && (
              <>
                {' · '}
                <Link href={calendarLinks.ics} style={inlineLinkStyle}>
                  Apple
                </Link>
              </>
            )}
            {' · '}
            <Link href={calendarLinks.outlook} style={inlineLinkStyle}>
              Outlook
            </Link>
          </Text>
        </>
      )}
    </Section>
  );
}

/**
 * The event's own photo (the one on the landing page), else the session
 * type's stock header. The slot "session-image".
 */
function SessionImage({
  sessionImageUrl,
  sessionType,
}: Pick<ConfirmationEmailProps, 'sessionImageUrl' | 'sessionType'>) {
  const imageUrl =
    proxyImageUrl(sessionImageUrl) ||
    `${ASSET_BASE}/${getConfirmationContent(sessionType).headerImage}`;
  return imageUrl ? <Img src={imageUrl} width="512" alt="" style={sessionImage} /> : null;
}

/** The session type's questions and answers, on a card. The slot "faqs". */
function Faqs({ sessionType }: Pick<ConfirmationEmailProps, 'sessionType'>) {
  const { faqs } = getConfirmationContent(sessionType);
  if (faqs.length === 0) return null;
  return (
    <Section style={detailsSection}>
      {faqs.map((faq, index) => (
        <Section key={faq.question}>
          <Text style={faqLabelStyle}>{faq.question}</Text>
          <Text
            style={{
              ...faqAnswerStyle,
              margin: index === faqs.length - 1 ? 0 : '0 0 14px',
            }}
          >
            {faq.answer}
          </Text>
        </Section>
      ))}
    </Section>
  );
}

/**
 * The single confirmation email. All per-session-type copy (heading, intro,
 * header image, background, FAQs) is resolved from `confirmation-content.ts`
 * via `sessionType`; this component owns the shared structure.
 *
 * Reading order is deliberate: greeting, then the details card (when / where /
 * calendar), then the type-specific copy, then the event photo, then FAQs.
 */
export function ConfirmationEmail(props: ConfirmationEmailProps) {
  const { firstName, sessionTitle, dateLabel, timeLabel, sessionType } = props;
  const content = getConfirmationContent(sessionType);
  // Inbox snippet: the facts, not a restatement of the subject.
  const preview = timeLabel
    ? `${dateLabel} · ${timeLabel} · ${VENUE.street}, ${VENUE.cityStateZip}`
    : `You're booked for ${sessionTitle}`;

  return (
    <EmailLayout preview={preview} background={content.background ?? 'clouds'}>
      <Text style={heading}>{content.headingText}</Text>
      <Text style={text}>
        Hi {firstName}, you're all set for {sessionTitle}.
      </Text>

      <Text style={text}>{content.introBody}</Text>

      <Text style={{ ...text, ...valueBoldStyle }}>
        Need to add someone to your reservation, change your time slot or cancel? Just reply to this
        email. <br /> <br />
      </Text>
      <Text style={{ ...text, marginBottom: '24px', fontStyle: 'italic' }}>
        Cancel at least 2 hours before your start time and your credits go straight back to your
        account.
      </Text>

      <BookingDetails {...props} />
      <SessionImage {...props} />
      <Faqs sessionType={sessionType} />
    </EmailLayout>
  );
}

/** Its words live in email_templates; this fills them in (see emails/editable). */
export const confirmationEditable: EditableTemplate<'confirmation'> = {
  values: (p) => {
    const content = getConfirmationContent(p.sessionType);
    return {
      firstName: p.firstName,
      sessionTitle: p.sessionTitle,
      dateLabel: p.dateLabel,
      timeLabel: p.timeLabel,
      arrivalLabel: str(p.arrivalLabel),
      heading: content.headingText,
      intro: content.introBody,
      venueAddress: `${VENUE.street}, ${VENUE.cityStateZip}`,
      sessionType: p.sessionType,
    };
  },
  slots: {
    'booking-details': (p) => <BookingDetails {...p} />,
    'session-image': (p) => <SessionImage {...p} />,
    faqs: (p) => <Faqs sessionType={p.sessionType} />,
  },
  background: (p) => getConfirmationContent(p.sessionType).background ?? 'clouds',
};

export const sampleConfirmationProps: ConfirmationEmailProps = {
  firstName: 'Julien',
  sessionTitle: 'Signature Guided Class',
  dateLabel: 'Sat, June 20, 2026',
  timeLabel: '10:00 AM – 12:00 PM EDT',
  arrivalLabel: 'Please arrive by 9:45 AM to check in and get changed before we begin.',
  location: 'Pyre Sauna',
  sessionType: 'guided',
  // manageUrl: 'https://momence.com/sign-in',
  calendarLinks: {
    google:
      'https://calendar.google.com/calendar/render?action=TEMPLATE&text=Signature+Guided+Class+%40+Pyre&dates=20260620T140000Z%2F20260620T160000Z&location=Pyre+Sauna%2C+1000+Westover+Hills+Blvd%2C+Richmond%2C+VA+23225',
    outlook:
      'https://outlook.live.com/calendar/0/action/compose?rru=addevent&subject=Signature+Guided+Class+%40+Pyre&startdt=2026-06-20T14%3A00%3A00Z&enddt=2026-06-20T16%3A00%3A00Z',
    ics: 'https://integrations.pyresauna.com/api/calendar/event.ics?d=sample',
  },
};
