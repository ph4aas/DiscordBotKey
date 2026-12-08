'use strict';

require('dotenv').config();
const http = require('http');
const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  StringSelectMenuBuilder,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits
} = require('discord.js');

const {
  DISCORD_BOT_TOKEN,
  DISCORD_CLIENT_ID,
  DISCORD_GUILD_ID,
  BUYER_ROLE_ID = '1577355443611635883',
  ADMIN_USER_ID,
  MEMBER_ROLE_ID = '1575858097317220474',
  DYNEX_BASE_URL = 'https://dynexprotector.vawnhat18th6.workers.dev',
  SUPABASE_URL = 'https://dynexprotector.vawnhat18th6.workers.dev',
  SUPABASE_SECRET_KEY
} = process.env;

const HWID_RESET_COOLDOWN_MS = 3 * 24 * 60 * 60 * 1000;
const TUTIEN_ALLOWED_CHANNEL_ID = '1569699076943909005';
const TUTIEN_TARGET_TAG = 'Bot Tu Tiên#1306';
const pendingResetCodes = new Map();

async function sbFetch(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: options.method || 'GET',
    headers: {
      apikey: SUPABASE_SECRET_KEY,
      Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API (${res.status}): ${text.slice(0, 140)}`);
  }
  if (options.noJson) return true;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function isPremiumKey(row) {
  return Boolean(row && typeof row.key_value === 'string' && row.key_value.startsWith('DYNEXPREMIUM-'));
}

function isKeyActive(row) {
  if (!isPremiumKey(row) || row.is_banned) return false;
  if (!row.expires_at) return true;
  return new Date(row.expires_at).getTime() > Date.now();
}

function formatRemainingTime(iso) {
  if (!iso) return '♾️ Vĩnh viễn';
  const ms = new Date(iso).getTime() - Date.now();
  if (Number.isNaN(ms)) return '—';
  if (ms <= 0) return '⌛ Đã hết hạn';
  const totalHours = Math.floor(ms / 3600000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return days > 0 ? `⏳ Còn ${days} ngày ${hours} giờ` : `⏳ Còn ${hours} giờ`;
}

function formatHwidCooldown(lastResetIso) {
  if (!lastResetIso) return '✅ Sẵn sàng Reset Free';
  const lastMs = new Date(lastResetIso).getTime();
  if (Number.isNaN(lastMs)) return '✅ Sẵn sàng Reset Free';
  const leftMs = lastMs + HWID_RESET_COOLDOWN_MS - Date.now();
  if (leftMs <= 0) return '✅ Sẵn sàng Reset Free';
  const hours = Math.floor(leftMs / 3600000);
  const mins = Math.floor((leftMs % 3600000) / 60000);
  return `🔒 Còn **${hours} giờ ${mins} phút** nữa`;
}

function buildPanelMessage() {
  const embed = new EmbedBuilder()
    .setColor(0xf59e0b)
    .setTitle('⚡ DYNEX HUB — CONTROL CENTER')
    .setDescription(
      'Bảng điều khiển thành viên **Dynex Hub**. Chọn thao tác bên dưới:\n\n' +
      '> 🎟️ **Redeem Key** — Kích hoạt Key & tự động nhận **Role VIP**\n' +
      '> 📊 **Check Status** — Xem hạn Key & thời gian chờ Reset HWID Free\n' +
      '> 🖥️ **Reset HWID** — Tự mở khóa HWID miễn phí (mỗi 3 ngày)\n' +
      '> 🔑 **Code RS-HWID** — Nhập mã Reset để chọn Key cần mở khóa\n' +
      '> 📜 **Get Script** — Lấy Loader chạy script mới nhất'
    )
    .setFooter({ text: 'Dynex Hub • Liquid Glass System' })
    .setTimestamp();

  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('dynex_redeem_key').setLabel('Redeem Key').setEmoji('🎟️').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('dynex_check_status').setLabel('Check Status').setEmoji('📊').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('dynex_reset_hwid').setLabel('Reset HWID').setEmoji('🖥️').setStyle(ButtonStyle.Success)
  );

  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('dynex_code_rshwid').setLabel('Code RS-HWID').setEmoji('🔑').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('dynex_get_script').setLabel('Get Script').setEmoji('📜').setStyle(ButtonStyle.Secondary)
  );

  return { embeds: [embed], components: [row1, row2] };
}

async function giveRoleSafe(guild, userId, roleId, reason) {
  if (!guild || !roleId) return false;
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member || member.roles.cache.has(roleId)) return false;
  await member.roles.add(roleId, reason).catch(() => {});
  return true;
}

async function syncAllMembersRole(guild) {
  if (!guild || !MEMBER_ROLE_ID) return 0;
  const role = guild.roles.cache.get(MEMBER_ROLE_ID) || await guild.roles.fetch(MEMBER_ROLE_ID).catch(() => null);
  if (!role) return 0;
  const members = await guild.members.fetch().catch(() => null);
  if (!members) return 0;
  let added = 0;
  for (const m of members.values()) {
    if (m.user.bot || m.roles.cache.has(role.id)) continue;
    await m.roles.add(role, 'Dynex Hub: Auto Member Role').then(() => { added++; }).catch(() => {});
  }
  return added;
}

async function registerCommands() {
  if (!DISCORD_BOT_TOKEN || !DISCORD_CLIENT_ID) return;
  const commands = [
    new SlashCommandBuilder()
      .setName('panel')
      .setDescription('Gửi bảng Dynex Hub Control Center vào kênh hiện tại')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
      .toJSON()
  ];
  const rest = new REST({ version: '10' }).setToken(DISCORD_BOT_TOKEN);
  if (DISCORD_GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID), { body: commands });
  } else {
    await rest.put(Routes.applicationCommands(DISCORD_CLIENT_ID), { body: commands });
  }
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages]
});

client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  await registerCommands().catch((e) => console.error('Register commands error:', e.message));
  setTimeout(async () => {
    for (const guild of client.guilds.cache.values()) {
      const count = await syncAllMembersRole(guild);
      if (count > 0) console.log(`[AutoRole] Synced ${count} members in ${guild.name}`);
    }
  }, 5000);
});

client.on('guildMemberAdd', async (member) => {
  if (member.user.bot) return;
  await giveRoleSafe(member.guild, member.id, MEMBER_ROLE_ID, 'Dynex Hub: Auto Member Role');
});

client.on('messageCreate', async (message) => {
  try {
    if (!message.guild || !message.author || !message.author.bot) return;
    const tag = message.author.tag || `${message.author.username || ''}#${message.author.discriminator || ''}`;
    if (tag !== TUTIEN_TARGET_TAG || message.channelId === TUTIEN_ALLOWED_CHANNEL_ID) return;
    await message.delete().catch(() => {});
  } catch {}
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === 'panel') {
      await interaction.deferReply({ ephemeral: true });
      await interaction.channel.send(buildPanelMessage());
      await interaction.editReply('✅ Đã gửi Panel Dynex Hub!');
      return;
    }

    if (interaction.isButton()) {
      const uid = interaction.user.id;

      if (interaction.customId === 'dynex_redeem_key') {
        const modal = new ModalBuilder().setCustomId('modal_redeem_key').setTitle('🎟️ Redeem Key Premium');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('key_val')
              .setLabel('Nhập Key Premium (DYNEXPREMIUM-...)')
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          )
        );
        return interaction.showModal(modal);
      }

      if (interaction.customId === 'dynex_code_rshwid') {
        const modal = new ModalBuilder().setCustomId('modal_code_rshwid').setTitle('🔑 Nhập Code Reset HWID');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('reset_code')
              .setLabel('Mã Code Reset HWID')
              .setStyle(TextInputStyle.Short)
              .setRequired(true)
          )
        );
        return interaction.showModal(modal);
      }

      if (interaction.customId === 'dynex_get_script') {
        const loader = `loadstring(game:HttpGet("${DYNEX_BASE_URL}/raw/mainbf"))()`;
        return interaction.reply({
          ephemeral: true,
          content: `📜 **Dynex Hub Loader:**\n\`\`\`lua\n${loader}\n\`\`\``
        });
      }

      if (interaction.customId === 'dynex_check_status') {
        await interaction.deferReply({ ephemeral: true });
        const keys = await sbFetch(`script_keys?discord_user_id=eq.${encodeURIComponent(uid)}&order=created_at.desc`);
        const list = (Array.isArray(keys) ? keys : []).filter(isPremiumKey);
        if (list.length === 0) {
          return interaction.editReply('❌ Bạn chưa liên kết Key Premium nào. Hãy bấm **🎟️ Redeem Key** trước!');
        }
        const lines = list.slice(0, 10).map((k, idx) => {
          const st = k.is_banned ? '⛔ Bị khóa' : (isKeyActive(k) ? '🟢 Hoạt động' : '🔴 Hết hạn');
          const exp = formatRemainingTime(k.expires_at);
          const cd = formatHwidCooldown(k.last_hwid_reset_at);
          const hwidTxt = k.hwid ? `\`${String(k.hwid).slice(0, 10)}...\`` : '`Chưa gắn`';
          return `**${idx + 1}. \`${k.key_value}\`** (${k.script_slug})\n• Trạng thái: ${st} | ${exp}\n• HWID: ${hwidTxt} | Reset Free: ${cd}`;
        });
        const embed = new EmbedBuilder()
          .setColor(0xf59e0b)
          .setTitle('📊 Trạng Thái Key & Reset HWID')
          .setDescription(lines.join('\n\n'));
        return interaction.editReply({ embeds: [embed] });
      }

      if (interaction.customId === 'dynex_reset_hwid') {
        await interaction.deferReply({ ephemeral: true });
        const keys = await sbFetch(`script_keys?discord_user_id=eq.${encodeURIComponent(uid)}&order=created_at.desc`);
        const active = (Array.isArray(keys) ? keys : []).filter(isKeyActive);
        if (active.length === 0) {
          return interaction.editReply('❌ Bạn chưa có Key Premium đang hoạt động.');
        }
        const menu = new StringSelectMenuBuilder()
          .setCustomId('select_free_rshwid')
          .setPlaceholder('Chọn Key muốn Reset HWID Free...')
          .addOptions(
            active.slice(0, 25).map((k) => ({
              label: k.key_value,
              description: `${k.script_slug} • ${formatHwidCooldown(k.last_hwid_reset_at).replace(/\*/g, '')}`,
              value: String(k.id)
            }))
          );
        return interaction.editReply({
          content: '🖥️ Chọn Key bạn muốn **Reset HWID Free**:',
          components: [new ActionRowBuilder().addComponents(menu)]
        });
      }
    }

    if (interaction.isStringSelectMenu()) {
      const uid = interaction.user.id;

      if (interaction.customId === 'select_free_rshwid') {
        await interaction.deferUpdate();
        const keyId = interaction.values[0];
        const rows = await sbFetch(`script_keys?id=eq.${encodeURIComponent(keyId)}&discord_user_id=eq.${encodeURIComponent(uid)}&limit=1`);
        const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (!row || !isKeyActive(row)) {
          return interaction.editReply({ content: '❌ Key không hợp lệ hoặc đã hết hạn.', components: [] });
        }
        if (row.last_hwid_reset_at) {
          const left = new Date(row.last_hwid_reset_at).getTime() + HWID_RESET_COOLDOWN_MS - Date.now();
          if (left > 0) {
            return interaction.editReply({
              content: `⏳ Key \`${row.key_value}\` chưa hết cooldown! ${formatHwidCooldown(row.last_hwid_reset_at)}.`,
              components: []
            });
          }
        }
        await sbFetch(`script_keys?id=eq.${row.id}`, {
          method: 'PATCH',
          body: { hwid: null, last_hwid_reset_at: new Date().toISOString() },
          noJson: true
        });
        return interaction.editReply({
          content: `✅ Đã Reset HWID Free thành công cho key \`${row.key_value}\`!`,
          components: []
        });
      }

      if (interaction.customId === 'select_code_rshwid') {
        await interaction.deferUpdate();
        const keyId = interaction.values[0];
        const code = pendingResetCodes.get(uid);
        if (!code) {
          return interaction.editReply({ content: '❌ Phiên nhập Code đã hết hạn, vui lòng bấm lại **Code RS-HWID**.', components: [] });
        }
        const rows = await sbFetch(`script_keys?id=eq.${encodeURIComponent(keyId)}&discord_user_id=eq.${encodeURIComponent(uid)}&limit=1`);
        const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (!row) {
          return interaction.editReply({ content: '❌ Không tìm thấy Key thuộc tài khoản của bạn.', components: [] });
        }
        const ownerFilter = ADMIN_USER_ID ? `&user_id=eq.${encodeURIComponent(ADMIN_USER_ID)}` : `&user_id=eq.${encodeURIComponent(row.user_id)}`;
        const deleted = await sbFetch(`reset_codes?code=eq.${encodeURIComponent(code)}${ownerFilter}`, {
          method: 'DELETE',
          headers: { Prefer: 'return=representation' }
        });
        pendingResetCodes.delete(uid);
        if (!Array.isArray(deleted) || deleted.length === 0) {
          return interaction.editReply({ content: '❌ Code Reset HWID không hợp lệ hoặc đã được sử dụng.', components: [] });
        }
        await sbFetch(`script_keys?id=eq.${row.id}`, {
          method: 'PATCH',
          body: { hwid: null },
          noJson: true
        });
        return interaction.editReply({
          content: `✅ Đã Reset HWID thành công cho key \`${row.key_value}\` bằng Code \`${code}\`!`,
          components: []
        });
      }
    }

    if (interaction.isModalSubmit()) {
      const uid = interaction.user.id;

      if (interaction.customId === 'modal_redeem_key') {
        await interaction.deferReply({ ephemeral: true });
        const keyVal = interaction.fields.getTextInputValue('key_val').trim();
        if (!keyVal.startsWith('DYNEXPREMIUM-')) {
          return interaction.editReply('❌ Chỉ hỗ trợ **Key Premium** (`DYNEXPREMIUM-...`).');
        }
        const rows = await sbFetch(`script_keys?key_value=eq.${encodeURIComponent(keyVal)}&limit=1`);
        const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (!row) return interaction.editReply('❌ Key không tồn tại.');
        if (!isKeyActive(row)) return interaction.editReply('❌ Key đã hết hạn hoặc bị khóa.');
        if (row.discord_user_id && row.discord_user_id !== uid) {
          return interaction.editReply('❌ Key này đã được liên kết với tài khoản Discord khác.');
        }
        await sbFetch(`script_keys?id=eq.${row.id}`, {
          method: 'PATCH',
          body: { discord_user_id: uid },
          noJson: true
        });
        const vipGiven = await giveRoleSafe(interaction.guild, uid, BUYER_ROLE_ID, 'Dynex Hub: Redeem Key VIP');
        const vipNote = vipGiven ? '\n👑 Đã tự động cấp **Role VIP** cho bạn!' : '';
        return interaction.editReply(`✅ Đã kích hoạt & liên kết Key \`${row.key_value}\` (${row.script_slug})!${vipNote}`);
      }

      if (interaction.customId === 'modal_code_rshwid') {
        await interaction.deferReply({ ephemeral: true });
        const code = interaction.fields.getTextInputValue('reset_code').trim();
        const ownerFilter = ADMIN_USER_ID ? `&user_id=eq.${encodeURIComponent(ADMIN_USER_ID)}` : '';
        const codeRows = await sbFetch(`reset_codes?code=eq.${encodeURIComponent(code)}${ownerFilter}&limit=1`);
        if (!Array.isArray(codeRows) || codeRows.length === 0) {
          return interaction.editReply('❌ Code Reset HWID không hợp lệ hoặc đã được sử dụng.');
        }
        const keys = await sbFetch(`script_keys?discord_user_id=eq.${encodeURIComponent(uid)}&order=created_at.desc`);
        const list = (Array.isArray(keys) ? keys : []).filter(isPremiumKey);
        if (list.length === 0) {
          return interaction.editReply('❌ Bạn chưa liên kết Key Premium nào để Reset.');
        }
        pendingResetCodes.set(uid, code);
        const menu = new StringSelectMenuBuilder()
          .setCustomId('select_code_rshwid')
          .setPlaceholder('Chọn Key muốn Reset HWID bằng Code...')
          .addOptions(
            list.slice(0, 25).map((k) => ({
              label: k.key_value,
              description: `${k.script_slug} • ${formatRemainingTime(k.expires_at).replace(/\*/g, '')}`,
              value: String(k.id)
            }))
          );
        return interaction.editReply({
          content: `🔑 Code \`${code}\` hợp lệ! Hãy chọn **Key** bạn muốn Reset HWID:`,
          components: [new ActionRowBuilder().addComponents(menu)]
        });
      }
    }
  } catch (err) {
    console.error(err);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply('❌ Đã xảy ra lỗi xử lý.').catch(() => {});
    }
  }
});

if (!DISCORD_BOT_TOKEN || !SUPABASE_SECRET_KEY) {
  console.error('Missing DISCORD_BOT_TOKEN or SUPABASE_SECRET_KEY in .env');
  process.exit(1);
}

const HEALTH_PORT = Number(process.env.PORT) || 8000;
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Dynex Discord Bot is running');
}).listen(HEALTH_PORT, '0.0.0.0', () => {
  console.log(`Health server listening on port ${HEALTH_PORT}`);
});

client.on('error', (err) => console.error('Client error:', err.message));
client.on('shardError', (err) => console.error('Shard error:', err.message));

client.login(DISCORD_BOT_TOKEN).catch((err) => {
  console.error('DISCORD LOGIN ERROR:', err && err.message ? err.message : err);
});
