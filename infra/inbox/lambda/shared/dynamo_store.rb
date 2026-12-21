# frozen_string_literal: true

require 'securerandom'

# The only code that talks to DynamoDB. One table keyed pk (inbox#ROLE,
# doc#NAME or nonce#KEY) and sk: a 20-digit nanosecond time plus `#` and 8
# hex, so sk order is time order and a message's sk is its poll cursor. Doc
# versions use `v#` + sk. Items are plain hashes (the SDK's simple
# attributes), so a test can hand in an in-memory client.
class InboxDynamoStore
  MESSAGE_TTL = 30 * 86_400
  # How long a doc version lives once a newer one replaces it. The latest
  # version has no ttl, so it is always kept.
  DOC_VERSION_TTL = 90 * 86_400

  Replay = Class.new(StandardError)

  # settle (seconds) hides messages younger than that from a poll. A cursor is
  # a clock reading taken before the write commits, so two concurrent senders
  # can commit out of cursor order; a reader that saved the later cursor would
  # never see the earlier message. Waiting out the write window closes that.
  def initialize(table:, client: nil, now: -> { Time.now.utc }, settle: 0)
    @table, @client, @now, @settle = table, client, now, settle
  end

  # Records key until the unix time expires_at; raises Replay if it is
  # already there.
  def claim_nonce(key, expires_at)
    client.put_item(table_name: @table, item: { 'pk' => "nonce##{key}", 'sk' => '-', 'ttl' => expires_at.to_i },
                    condition_expression: 'attribute_not_exists(pk)')
  rescue StandardError => e
    raise Replay if e.class.name.to_s.end_with?('ConditionalCheckFailedException')

    raise
  end

  def put_message(role:, from:, subject:, body:)
    now = @now.call.utc
    cursor = self.class.sort_key(now)
    client.put_item(table_name: @table, item: {
                      'pk' => "inbox##{role}", 'sk' => cursor, 'from' => from, 'subject' => subject, 'body' => body,
                      'created' => self.class.rfc3339_nano(now), 'ttl' => now.to_i + MESSAGE_TTL
                    })
    { role: role, cursor: cursor, from: from, subject: subject, body: body, created: now }
  end

  # Messages strictly after since, oldest first, settled ones only. The read
  # is strongly consistent: an eventually consistent read can skip a committed
  # message while returning a later one, and the saved cursor then hides it.
  def messages(role, since, limit)
    values = { ':pk' => "inbox##{role}" }
    condition = 'pk = :pk'
    unless since.to_s.empty?
      condition += ' AND sk > :since'
      values[':since'] = since
    end
    items = client.query(table_name: @table, key_condition_expression: condition,
                         expression_attribute_values: values, limit: limit, consistent_read: true).items
    settled = self.class.sort_key_time(@now.call.utc - @settle)
    items.take_while { |it| it['sk'][0, 20] <= settled }.map do |it|
      { role: role, cursor: it['sk'], from: it['from'].to_s, subject: it['subject'].to_s, body: it['body'].to_s,
        created: self.class.parse_time(it['created']) }
    end
  end

  # Every put is a new version with no ttl; the version it replaces gets
  # DOC_VERSION_TTL.
  def put_doc(name:, updated_by:, body:)
    prev = latest_doc(name)
    now = @now.call.utc
    version = self.class.sort_key(now)
    client.put_item(table_name: @table, item: {
                      'pk' => "doc##{name}", 'sk' => "v##{version}", 'from' => updated_by, 'body' => body,
                      'created' => self.class.rfc3339_nano(now)
                    })
    if prev
      client.update_item(table_name: @table, key: { 'pk' => "doc##{name}", 'sk' => "v##{prev[:version]}" },
                         update_expression: 'SET #t = :t', expression_attribute_names: { '#t' => 'ttl' },
                         expression_attribute_values: { ':t' => now.to_i + DOC_VERSION_TTL })
    end
    { name: name, version: version, updated_by: updated_by, updated: now }
  end

  # The newest version, or nil.
  def latest_doc(name)
    it = client.query(table_name: @table, key_condition_expression: 'pk = :pk AND begins_with(sk, :v)',
                      expression_attribute_values: { ':pk' => "doc##{name}", ':v' => 'v#' },
                      scan_index_forward: false, limit: 1).items.first
    return unless it

    { name: name, version: it['sk'].delete_prefix('v#'), updated_by: it['from'].to_s, body: it['body'].to_s,
      updated: self.class.parse_time(it['created']) }
  end

  def self.sort_key_time(time) = format('%020d', (time.to_i * 1_000_000_000) + time.nsec)

  def self.sort_key(time) = "#{sort_key_time(time)}##{SecureRandom.hex(4)}"

  # Go's time.RFC3339Nano: trailing zeros of the fraction dropped.
  def self.rfc3339_nano(time)
    frac = format('%09d', time.nsec).sub(/0+\z/, '')
    "#{time.utc.strftime('%Y-%m-%dT%H:%M:%S')}#{".#{frac}" unless frac.empty?}Z"
  end

  def self.parse_time(text)
    Time.iso8601(text.to_s).utc
  rescue ArgumentError
    Time.at(0).utc
  end

  private

  def client
    @client ||= begin
      require 'aws-sdk-dynamodb'
      Aws::DynamoDB::Client.new
    end
  end
end
